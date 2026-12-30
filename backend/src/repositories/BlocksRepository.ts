import bitcoinApi from '../api/bitcoin/bitcoin-api-factory';
import { BlockExtended, BlockExtension, BlockPrice, EffectiveFeeStats, MempoolTransactionExtended, StaleTipBlock } from '../mempool.interfaces';
import DB from '../database';
import logger from '../logger';
import { Common } from '../api/common';
import PoolsRepository from './PoolsRepository';
import HashratesRepository from './HashratesRepository';
import { RowDataPacket } from 'mysql2';
import { PoolConnection } from 'mysql2/promise';
import BlocksSummariesRepository from './BlocksSummariesRepository';
import DifficultyAdjustmentsRepository from './DifficultyAdjustmentsRepository';
import bitcoinClient from '../api/bitcoin/bitcoin-client';
import config from '../config';
import chainTips from '../api/chain-tips';
import blocks from '../api/blocks';
import AccelerationRepository from './AccelerationRepository';
import {
  computeMinFeeRate,
  MIN_FEE_RATE_BATCH_SIZE,
  MinFeeRateDay,
  MinFeeRateTx,
  MIN_FEE_RATE_START_TIMESTAMP,
  MIN_FEE_RATE_VERSION,
} from '../api/mining/min-fee-rate';
import { makeBlockTemplate } from '../api/mini-miner';
import transactionUtils from '../api/transaction-utils';
import { isSv2Coinbase, parseDATUMTemplateCreator, parseDMNDTemplateCreator } from '../utils/bitcoin-script';
import poolsUpdater from '../tasks/pools-updater';

interface DatabaseBlock {
  index_version: number;
  id: string;
  height: number;
  version: number;
  timestamp: number;
  bits: number;
  nonce: number;
  difficulty: number;
  merkle_root: string;
  tx_count: number;
  size: number;
  weight: number;
  previousblockhash: string;
  mediantime: number;
  totalFees: number;
  medianFee: number;
  feeRange: string;
  reward: number;
  poolId: number;
  poolName: string;
  poolSlug: string;
  avgFee: number;
  avgFeeRate: number;
  coinbaseRaw: string;
  coinbaseAddress: string;
  coinbaseAddresses: string;
  coinbaseSignature: string;
  coinbaseSignatureAscii: string;
  avgTxSize: number;
  totalInputs: number;
  totalOutputs: number;
  totalOutputAmt: number;
  medianFeeAmt: number;
  feePercentiles: string;
  segwitTotalTxs: number;
  segwitTotalSize: number;
  segwitTotalWeight: number;
  header: string;
  utxoSetChange: number;
  utxoSetSize: number;
  totalInputAmt: number;
  firstSeen: string; // UNIX_TIMESTAMP() returns a string when applied to datetime(6)
  stale: boolean;
  coinbaseBip54: boolean | null;
  matchRate: number | null;
  expectedFees: number | null;
  expectedWeight: number | null;
}

const BLOCK_DB_FIELDS = `
  blocks.index_version AS indexVersion,
  blocks.hash AS id,
  blocks.height,
  blocks.version,
  UNIX_TIMESTAMP(blocks.blockTimestamp) AS timestamp,
  blocks.bits,
  blocks.nonce,
  blocks.difficulty,
  blocks.merkle_root,
  blocks.tx_count,
  blocks.size,
  blocks.weight,
  blocks.previous_block_hash AS previousblockhash,
  UNIX_TIMESTAMP(blocks.median_timestamp) AS mediantime,
  blocks.fees AS totalFees,
  blocks.median_fee AS medianFee,
  blocks.fee_span AS feeRange,
  blocks.reward,
  pools.unique_id AS poolId,
  pools.name AS poolName,
  pools.slug AS poolSlug,
  blocks.avg_fee AS avgFee,
  blocks.avg_fee_rate AS avgFeeRate,
  blocks.coinbase_raw AS coinbaseRaw,
  blocks.coinbase_address AS coinbaseAddress,
  blocks.coinbase_addresses AS coinbaseAddresses,
  blocks.coinbase_signature AS coinbaseSignature,
  blocks.coinbase_signature_ascii AS coinbaseSignatureAscii,
  blocks.coinbase_bip_54 AS coinbaseBip54,
  blocks.avg_tx_size AS avgTxSize,
  blocks.total_inputs AS totalInputs,
  blocks.total_outputs AS totalOutputs,
  blocks.total_output_amt AS totalOutputAmt,
  blocks.median_fee_amt AS medianFeeAmt,
  blocks.fee_percentiles AS feePercentiles,
  blocks.segwit_total_txs AS segwitTotalTxs,
  blocks.segwit_total_size AS segwitTotalSize,
  blocks.segwit_total_weight AS segwitTotalWeight,
  blocks.header,
  blocks.utxoset_change AS utxoSetChange,
  blocks.utxoset_size AS utxoSetSize,
  blocks.total_input_amt AS totalInputAmt,
  UNIX_TIMESTAMP(blocks.first_seen) AS firstSeen,
  blocks.stale
`;

function auditFields(): string {
  return config.MEMPOOL.AUDIT ? `,
  blocks_audits.match_rate AS matchRate,
  blocks_audits.expected_fees AS expectedFees,
  blocks_audits.expected_weight AS expectedWeight` : '';
}

function auditJoin(): string {
  return config.MEMPOOL.AUDIT ? 'LEFT JOIN blocks_audits ON blocks_audits.hash = blocks.hash' : '';
}

class BlocksRepository {
  static version = 1;

  /**
   * Save indexed block data in the database
   * @asyncSafe
   */
  public async $saveBlockInDatabase(block: BlockExtended) {
    const truncatedCoinbaseSignature = block?.extras?.coinbaseSignature?.substring(0, 500);
    const truncatedCoinbaseSignatureAscii = block?.extras?.coinbaseSignatureAscii?.substring(0, 500);

    try {
      const query = `INSERT INTO blocks(
        height,             hash,                     blockTimestamp,    size,
        weight,             tx_count,                 coinbase_raw,      difficulty,
        pool_id,            fees,                     fee_span,          median_fee,
        reward,             version,                  bits,              nonce,
        merkle_root,        previous_block_hash,      avg_fee,           avg_fee_rate,
        median_timestamp,   header,                   coinbase_address,  coinbase_addresses,
        coinbase_signature, utxoset_size,             utxoset_change,    avg_tx_size,
        total_inputs,       total_outputs,            total_input_amt,   total_output_amt,
        fee_percentiles,    segwit_total_txs,         segwit_total_size, segwit_total_weight,
        median_fee_amt,     coinbase_signature_ascii, definition_hash,   index_version,
        stale,              first_seen,               coinbase_bip_54
      ) VALUE (
        ?, ?, FROM_UNIXTIME(?), ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        FROM_UNIXTIME(?), ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, FROM_UNIXTIME(?), ?
      )`;

      const poolDbId = await PoolsRepository.$getPoolByUniqueId(block.extras.pool.id);
      if (!poolDbId) {
        throw Error(`Could not find a mining pool with the unique_id = ${block.extras.pool.id}. This error should never be printed.`);
      }

      const params: any[] = [
        block.height,
        block.id,
        block.timestamp,
        block.size,
        block.weight,
        block.tx_count,
        block.extras.coinbaseRaw,
        block.difficulty,
        poolDbId.id,
        block.extras.totalFees,
        JSON.stringify(block.extras.feeRange),
        block.extras.medianFee,
        block.extras.reward,
        block.version,
        block.bits,
        block.nonce,
        block.merkle_root,
        block.previousblockhash,
        block.extras.avgFee,
        block.extras.avgFeeRate,
        block.mediantime,
        block.extras.header,
        block.extras.coinbaseAddress,
        block.extras.coinbaseAddresses ? JSON.stringify(block.extras.coinbaseAddresses) : null,
        truncatedCoinbaseSignature,
        block.extras.utxoSetSize,
        block.extras.utxoSetChange,
        block.extras.avgTxSize,
        block.extras.totalInputs,
        block.extras.totalOutputs,
        block.extras.totalInputAmt,
        block.extras.totalOutputAmt,
        block.extras.feePercentiles ? JSON.stringify(block.extras.feePercentiles) : null,
        block.extras.segwitTotalTxs,
        block.extras.segwitTotalSize,
        block.extras.segwitTotalWeight,
        block.extras.medianFeeAmt,
        truncatedCoinbaseSignatureAscii,
        poolsUpdater.currentSha,
        BlocksRepository.version,
        (block.stale ? 1 : 0),
        block.extras.firstSeen === null ? 1 : block.extras.firstSeen, // Sentinel value 1 indicates that we could not find first seen time
        block.extras.coinbaseBip54 ?? null
      ];

      await DB.query(query, params);
    } catch (e: any) {
      if (e.errno === 1062) { // ER_DUP_ENTRY - This scenario is possible upon node backend restart or if a stale block is reconnected
        if (!block.stale) {
          logger.debug(`$saveBlockInDatabase() - Block ${block.height} has already been indexed, setting as canonical`, logger.tags.mining);
          try {
            await this.$setCanonicalBlockAtHeight(block.id, block.height);
          } catch (e: any) {
            logger.err(`Cannot set canonical block at height ${block.height}. Reason: ` + (e instanceof Error ? e.message : e));
          }
        } else {
          logger.debug(`$saveBlockInDatabase() - Block ${block.height} has already been indexed, ignoring`, logger.tags.mining);
        }
      } else {
        logger.err('Cannot save indexed block into db. Reason: ' + (e instanceof Error ? e.message : e), logger.tags.mining);
        throw e;
      }
    }
  }

  /**
   * Save newly indexed data from core coinstatsindex
   *
   * @param utxoSetSize
   * @param totalInputAmt
   * @asyncSafe
   */
  public async $updateCoinStatsIndexData(blockHash: string, utxoSetSize: number,
    totalInputAmt: number
  ) : Promise<void> {
    try {
      const query = `
        UPDATE blocks
        SET utxoset_size = ?, total_input_amt = ?
        WHERE hash = ?
      `;
      const params: any[] = [
        utxoSetSize,
        totalInputAmt,
        blockHash
      ];
      await DB.query(query, params);
    } catch (e: any) {
      logger.err('Cannot update indexed block coinstatsindex. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Update missing fee amounts fields
   *
   * @param blockHash
   * @param feeAmtPercentiles
   * @param medianFeeAmt
   * @asyncSafe
   */
  public async $updateFeeAmounts(blockHash: string, feeAmtPercentiles, medianFeeAmt) : Promise<void> {
    try {
      const query = `
        UPDATE blocks
        SET fee_percentiles = ?, median_fee_amt = ?
        WHERE hash = ?
      `;
      const params: any[] = [
        JSON.stringify(feeAmtPercentiles),
        medianFeeAmt,
        blockHash
      ];
      await DB.query(query, params);
    } catch (e: any) {
      logger.err(`Cannot update fee amounts for block ${blockHash}. Reason: ' + ${e instanceof Error ? e.message : e}`);
      throw e;
    }
  }

  /**
   * Get all block height that have not been indexed between [startHeight, endHeight]
   * @asyncSafe
   */
  public async $getMissingBlocksBetweenHeights(startHeight: number, endHeight: number): Promise<number[]> {
    // Ensure startHeight is the lower value and endHeight is the higher value
    const minHeight = Math.min(startHeight, endHeight);
    const maxHeight = Math.max(startHeight, endHeight);

    if (minHeight === maxHeight) {
      return [];
    }

    try {
      const [rows]: any[] = await DB.query(`
        SELECT height
        FROM blocks
        WHERE height >= ? AND height <= ? AND stale = 0
        ORDER BY height ASC;
      `, [minHeight, maxHeight]);

      const indexedBlockHeights: number[] = [];
      rows.forEach((row: any) => { indexedBlockHeights.push(row.height); });
      const seekedBlocks: number[] = Array.from(Array(maxHeight - minHeight + 1).keys(), n => n + minHeight);
      const missingBlocksHeights = seekedBlocks.filter(x => indexedBlockHeights.indexOf(x) === -1);

      return missingBlocksHeights;
    } catch (e) {
      logger.err('Cannot retrieve blocks list to index. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Return most recent block height
   * @asyncSafe
   */
  public async $mostRecentBlockHeight(): Promise<number> {
    try {
      const [row] = await DB.query('SELECT MAX(height) as maxHeight from blocks');
      return row[0]['maxHeight'];
    } catch (e) {
      logger.err(`Cannot count blocks for this pool (using offset). Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get blocks count for a period
   * @asyncSafe
   */
  public async $blockCount(poolId: number | null, interval: string | null = null): Promise<number> {
    interval = Common.getSqlInterval(interval);

    const params: any[] = [];
    let query;
    if (!poolId && !interval) {
      // optimized query to get full indexed block count
      query = `SELECT CAST(COALESCE(MAX(height) - MIN(height) + 1, 0) AS SIGNED) as blockCount FROM blocks`;
    } else if (!poolId) {
      // optimized query for indexed count within an interval
      query = `SELECT GREATEST(0, COALESCE(
        CAST((SELECT height FROM blocks WHERE stale = 0 AND blockTimestamp <= NOW() ORDER BY blockTimestamp DESC LIMIT 1) AS SIGNED) -
        CAST((SELECT height FROM blocks WHERE stale = 0 AND blockTimestamp >= DATE_SUB(NOW(), INTERVAL ${interval}) ORDER BY blockTimestamp ASC LIMIT 1) AS SIGNED) + 1
      , 0)) as blockCount`;
    } else {
      // for specific pools, we do still have to actually count the blocks
      query = `SELECT count(*) as blockCount
        FROM blocks
        WHERE stale = 0 AND pool_id = ?`;
      params.push(poolId);

      if (interval) {
        query += ` AND blockTimestamp BETWEEN DATE_SUB(NOW(), INTERVAL ${interval}) AND NOW()`;
      }
    }

    try {
      const [rows] = await DB.query(query, params);
      return <number>rows[0].blockCount;
    } catch (e) {
      logger.err(`Cannot count blocks for this pool (using offset). Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get blocks count between two dates
   * @param poolId
   * @param from - The oldest timestamp
   * @param to - The newest timestamp
   * @returns
   * @asyncSafe
   */
  public async $blockCountBetweenTimestamp(poolId: number | null, from: number, to: number): Promise<number> {
    const params: any[] = [];
    let query = `SELECT
      count(height) as blockCount,
      max(height) as lastBlockHeight
      FROM blocks
      WHERE stale = 0`;

    if (poolId) {
      query += ` AND pool_id = ?`;
      params.push(poolId);
    }

    query += ` AND blockTimestamp BETWEEN FROM_UNIXTIME('${from}') AND FROM_UNIXTIME('${to}')`;

    try {
      const [rows] = await DB.query(query, params);
      return <number>rows[0];
    } catch (e) {
      logger.err(`Cannot count blocks for this pool (using timestamps). Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get blocks count for a period
   * @asyncSafe
   */
   public async $blockCountBetweenHeight(startHeight: number, endHeight: number): Promise<number> {
    const params: any[] = [];
    const query = `SELECT count(height) as blockCount
      FROM blocks
      WHERE height <= ${startHeight} AND height >= ${endHeight} AND stale = 0`;

    try {
      const [rows] = await DB.query(query, params);
      return <number>rows[0].blockCount;
    } catch (e) {
      logger.err(`Cannot count blocks for this pool (using offset). Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get average block health for all blocks for a single pool
   * @asyncSafe
   */
  public async $getAvgBlockHealthPerPoolId(poolId: number): Promise<number | null> {
    const params: any[] = [];
    const query = `
      SELECT AVG(blocks_audits.match_rate) AS avg_match_rate
      FROM blocks
      JOIN blocks_audits ON blocks.height = blocks_audits.height
      WHERE blocks.pool_id = ? AND stale = 0
    `;
    params.push(poolId);

    try {
      const [rows] = await DB.query(query, params);
      if (!rows[0] || rows[0].avg_match_rate == null) {
        return null;
      }
      return Math.round(rows[0].avg_match_rate * 100) / 100;
    } catch (e) {
      logger.err(`Cannot get average block health for pool id ${poolId}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get average block health for all blocks for a single pool
   * @asyncSafe
   */
  public async $getTotalRewardForPoolId(poolId: number): Promise<number> {
    const params: any[] = [];
    const query = `
      SELECT sum(reward) as total_reward
      FROM blocks
      WHERE blocks.pool_id = ? AND stale = 0
    `;
    params.push(poolId);

    try {
      const [rows] = await DB.query(query, params);
      if (!rows[0] || !rows[0].total_reward) {
        return 0;
      }
      return rows[0].total_reward;
    } catch (e) {
      logger.err(`Cannot get total reward for pool id ${poolId}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get blocks mined by a specific mining pool
   * @asyncSafe
   */
  public async $getBlocksByPool(slug: string, startHeight?: number): Promise<BlockExtended[]> {
    const pool = await PoolsRepository.$getPool(slug);
    if (!pool) {
      throw new Error('This mining pool does not exist');
    }

    const params: any[] = [];
    let query = `
      SELECT ${BLOCK_DB_FIELDS}${auditFields()}
      FROM blocks
      JOIN pools ON blocks.pool_id = pools.id
      ${auditJoin()}
      WHERE pool_id = ? AND stale = 0`;
    params.push(pool.id);

    if (startHeight !== undefined) {
      query += ` AND blocks.height < ?`;
      params.push(startHeight);
    }

    query += ` ORDER BY blocks.height DESC
      LIMIT 100`;

    try {
      const [rows]: any[] = await DB.query(query, params);

      const blocks: BlockExtended[] = [];
      for (const block of rows) {
        blocks.push(await this.formatDbBlockIntoExtendedBlock(block as DatabaseBlock));
      }

      return blocks;
    } catch (e) {
      logger.err('Cannot get blocks for this pool. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get one block by height
   * @asyncSafe
   */
  public async $getBlockByHeight(height: number): Promise<BlockExtended | null> {
    try {
      const [rows]: any[] = await DB.query(`
        SELECT ${BLOCK_DB_FIELDS}${auditFields()}
        FROM blocks
        JOIN pools ON blocks.pool_id = pools.id
        ${auditJoin()}
        WHERE blocks.height = ? AND stale = 0`,
        [height]
      );

      if (rows.length <= 0) {
        return null;
      }

      return await this.formatDbBlockIntoExtendedBlock(rows[0] as DatabaseBlock);
    } catch (e) {
      logger.err(`Cannot get indexed block ${height}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get the canonical block hash at a given height
   * @asyncSafe
   */
  public async $getCanonicalBlockHashByHeight(height: number): Promise<string | null> {
    try {
      const [rows]: any[] = await DB.query(`
        SELECT hash
        FROM blocks
        WHERE height = ? AND stale = 0
        LIMIT 1`,
        [height]
      );

      if (rows.length <= 0) {
        return null;
      }

      return rows[0].hash;
    } catch (e) {
      logger.err(`Cannot get canonical block hash at height ${height}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Check whether a block hash is already present in the blocks table
   * @asyncSafe
   */
  public async $isBlockIndexed(hash: string): Promise<boolean> {
    if (!Common.indexingEnabled()) {
      return false;
    }
    try {
      const [rows]: any[] = await DB.query(`SELECT hash FROM blocks WHERE hash = ? LIMIT 1`, [hash]);
      return rows.length > 0;
    } catch (e) {
      logger.err(`Cannot check if block ${hash} is indexed. Reason: ` + (e instanceof Error ? e.message : e));
    }
    return false;
  }

  /**
   * Get one block by hash
   * @asyncSafe
   */
  public async $getBlockByHash(hash: string): Promise<BlockExtended | null> {
    try {
      const [rows]: any[] = await DB.query(`
        SELECT ${BLOCK_DB_FIELDS}${auditFields()}
        FROM blocks
        JOIN pools ON blocks.pool_id = pools.id
        ${auditJoin()}
        WHERE blocks.hash = ?`,
        [hash]
      );

      if (rows.length <= 0) {
        return null;
      }

      return await this.formatDbBlockIntoExtendedBlock(rows[0] as DatabaseBlock);
    } catch (e) {
      logger.err(`Cannot get indexed block ${hash}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get the fields shown for stale chain tips, for the canonical blocks at the given
   * heights and the blocks with the given hashes, in a single query
   * @asyncSafe
   */
  public async $getStaleTipBlocks(heights: number[], hashes: string[]): Promise<StaleTipBlock[]> {
    const conditions: string[] = [];
    if (heights.length) {
      conditions.push(`(blocks.height IN (${heights.map(() => '?').join(',')}) AND blocks.stale = 0)`);
    }
    if (hashes.length) {
      conditions.push(`blocks.hash IN (${hashes.map(() => '?').join(',')})`);
    }
    if (!conditions.length) {
      return [];
    }

    try {
      const [rows]: any[] = await DB.query(`
        SELECT
          blocks.hash AS id,
          blocks.height,
          UNIX_TIMESTAMP(blocks.blockTimestamp) AS timestamp,
          blocks.size,
          blocks.weight,
          blocks.tx_count,
          blocks.median_fee AS medianFee,
          blocks.fee_span AS feeRange,
          blocks.coinbase_raw AS coinbaseRaw,
          UNIX_TIMESTAMP(blocks.first_seen) AS firstSeen,
          pools.unique_id AS poolId,
          pools.name AS poolName,
          pools.slug AS poolSlug
        FROM blocks
        JOIN pools ON blocks.pool_id = pools.id
        WHERE ${conditions.join(' OR ')}`,
        [...heights, ...hashes]
      );

      return rows.map(row => ({
        id: row.id,
        height: row.height,
        timestamp: row.timestamp,
        size: row.size,
        weight: row.weight,
        tx_count: row.tx_count,
        extras: {
          medianFee: row.medianFee,
          feeRange: JSON.parse(row.feeRange),
          pool: {
            id: row.poolId,
            name: row.poolName,
            slug: row.poolSlug,
            minerNames: this.getPoolMinerNames(row.poolName, row.coinbaseRaw),
          },
          firstSeen: this.parseFirstSeen(row.firstSeen),
        },
      }));
    } catch (e) {
      logger.err(`Cannot get stale tip blocks. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Return blocks difficulty
   * @asyncSafe
   */
  public async $getBlocksDifficulty(): Promise<object[]> {
    try {
      const [rows]: any[] = await DB.query(`SELECT UNIX_TIMESTAMP(blockTimestamp) as time, height, difficulty, bits FROM blocks WHERE stale = 0 ORDER BY height ASC`);
      return rows;
    } catch (e) {
      logger.err('Cannot get blocks difficulty list from the db. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get the first block at or directly after a given timestamp
   * @param timestamp number unix time in seconds
   * @returns The height and timestamp of a block (timestamp might vary from given timestamp)
   * @asyncSafe
   */
  public async $getBlockHeightFromTimestamp(
    timestamp: number,
  ): Promise<{ height: number; hash: string; timestamp: number }> {
    try {
      // Get first block at or after the given timestamp
      const query = `SELECT height, hash, blockTimestamp as timestamp FROM blocks
        WHERE blockTimestamp <= FROM_UNIXTIME(?) AND stale = 0
        ORDER BY blockTimestamp DESC
        LIMIT 1`;
      const params = [timestamp];
      const [rows]: any[][] = await DB.query(query, params);
      if (rows.length === 0) {
        throw new Error(`No block was found before timestamp ${timestamp}`);
      }

      return rows[0];
    } catch (e) {
      logger.err(
        'Cannot get block height from timestamp from the db. Reason: ' +
          (e instanceof Error ? e.message : e),
      );
      throw e;
    }
  }

  /**
   * Get general block stats
   * @asyncSafe
   */
  public async $getBlockStats(blockCount: number): Promise<any> {
    try {
      // We need to use a subquery
      const query = `
        SELECT MIN(height) as startBlock, MAX(height) as endBlock, SUM(reward) as totalReward, SUM(fees) as totalFee, SUM(tx_count) as totalTx
        FROM
          (SELECT height, reward, fees, tx_count FROM blocks
          WHERE stale = 0
          ORDER by height DESC
          LIMIT ?) as sub`;

      const [rows]: any = await DB.query(query, [blockCount]);

      return rows[0];
    } catch (e) {
      logger.err('Cannot generate reward stats. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Check if the canonical chain of blocks is valid and fix it if needed
   * @asyncSafe
   */
  public async $validateChain(): Promise<boolean> {
    try {
      const start = new Date().getTime();
      const tip = await bitcoinApi.$getBlockHashTip();
      let firstBadBlockHeight: number | null = null;
      let firstBadBlockTimestamp: number | null = null;
      const [blocks]: any[] = await DB.query(`
        SELECT
          height,
          hash,
          previous_block_hash,
          UNIX_TIMESTAMP(blockTimestamp) AS timestamp,
          stale
        FROM blocks
        ORDER BY height DESC
      `);
      if (!blocks || blocks.length === 0) {
        throw new Error('Cannot validate chain: no indexed blocks in database'); 
      }
      const blocksByHash = {};
      const blocksByHeight = {};
      let minHeight = Infinity;
      for (const block of blocks) {
        blocksByHash[block.hash] = block;
        if (!blocksByHeight[block.height]) {
          blocksByHeight[block.height] = [block];
        } else {
          blocksByHeight[block.height].push(block);
        }
        minHeight = block.height;
      }

      // ensure that indexed blocks are correctly classified as stale or canonical
      // iterate back to genesis, resetting canonical status where necessary
      let hash = tip;
      const indexedTip = blocksByHash[hash];
      const tipHeight = indexedTip?.height ?? (await bitcoinApi.$getBlock(hash))?.height;
      if (typeof tipHeight !== 'number') {
         throw new Error(`Cannot validate chain: could not resolve tip block height for ${hash} from index or node`);
      }

      // stop at the last canonical block we're supposed to have indexed already
      let lastIndexedBlockHeight = minHeight;
      const indexedBlockAmount = Math.min(config.MEMPOOL.INDEXING_BLOCKS_AMOUNT, tipHeight);
      if (indexedBlockAmount > 0) {
        lastIndexedBlockHeight = Math.max(0, tipHeight - indexedBlockAmount + 1);
      }


      for (let height = tipHeight; height > lastIndexedBlockHeight; height--) {
        const block = blocksByHash[hash];
        if (!block) {
          // block hasn't been indexed
          // mark any other blocks at this height as stale
          if (blocksByHeight[height]?.length > 1) {
            await this.$setCanonicalBlockAtHeight(null, height);
          }
        } else if (block.stale) {
          // block is marked stale, but shouldn't be
          await this.$setCanonicalBlockAtHeight(block.hash, height);
          firstBadBlockHeight = height;
          firstBadBlockTimestamp = block.timestamp;
        }
        hash = block?.previous_block_hash;
        if (!hash) {
          if (height < minHeight) {
            // we haven't indexed anything below this height anyway
            height = -1;
            break;
          } else {
            logger.info('Some blocks are not indexed, looking up prevhashes directly for chain validation');
            hash = await bitcoinApi.$getBlockHash(height - 1);
          }
        }
      }

      if (firstBadBlockHeight != null) {
        logger.warn(`Chain divergence detected at block ${firstBadBlockHeight}`);
        if (firstBadBlockTimestamp != null) {
          await HashratesRepository.$deleteHashratesFromTimestamp(firstBadBlockTimestamp - 604800);
        }
        await DifficultyAdjustmentsRepository.$deleteAdjustementsFromHeight(firstBadBlockHeight);
        return false;
      }

      logger.debug(`validated best chain of ${tipHeight} blocks in ${new Date().getTime() - start} ms`);
      return true;
    } catch (e) {
      logger.err('Cannot validate chain of block hash. Reason: ' + (e instanceof Error ? e.message : e));
      return true; // Don't do anything if there is a db error
    }
  }

  /**
   * Get the historical averaged block fees
   * @asyncSafe
   */
  public async $getHistoricalBlockFees(div: number, interval: string | null, timespan?: {from: number, to: number}): Promise<any> {
    try {
      const withPrices = Common.blockPricesIndexingEnabled();

      let query = `SELECT
        CAST(AVG(blocks.height) as INT) as avgHeight,
        CAST(AVG(UNIX_TIMESTAMP(blockTimestamp)) as INT) as timestamp,
        CAST(AVG(fees) as INT) as avgFees${withPrices ? `,
        prices.USD` : ''}
        FROM blocks${withPrices ? `
        JOIN blocks_prices on blocks_prices.height = blocks.height
        JOIN prices on prices.id = blocks_prices.price_id` : ''}
        WHERE stale = 0
      `;

      if (interval !== null) {
        query += ` AND blockTimestamp BETWEEN DATE_SUB(NOW(), INTERVAL ${interval}) AND NOW()`;
      } else if (timespan) {
        query += ` AND blockTimestamp BETWEEN FROM_UNIXTIME(${timespan.from}) AND FROM_UNIXTIME(${timespan.to})`;
      }

      query += ` GROUP BY UNIX_TIMESTAMP(blockTimestamp) DIV ${div}`;

      const [rows]: any = await DB.query(query);
      return rows;
    } catch (e) {
      logger.err('Cannot generate block fees history. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get the historical averaged block rewards
   * @asyncSafe
   */
  public async $getHistoricalBlockRewards(div: number, interval: string | null): Promise<any> {
    try {
      const withPrices = Common.blockPricesIndexingEnabled();

      let query = `SELECT
        CAST(AVG(blocks.height) as INT) as avgHeight,
        CAST(AVG(UNIX_TIMESTAMP(blockTimestamp)) as INT) as timestamp,
        CAST(AVG(reward) as INT) as avgRewards${withPrices ? `,
        prices.USD` : ''}
        FROM blocks${withPrices ? `
        JOIN blocks_prices on blocks_prices.height = blocks.height
        JOIN prices on prices.id = blocks_prices.price_id` : ''}
        WHERE stale = 0
      `;

      if (interval !== null) {
        query += ` AND blockTimestamp BETWEEN DATE_SUB(NOW(), INTERVAL ${interval}) AND NOW()`;
      }

      query += ` GROUP BY UNIX_TIMESTAMP(blockTimestamp) DIV ${div}`;

      const [rows]: any = await DB.query(query);
      return rows;
    } catch (e) {
      logger.err('Cannot generate block rewards history. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get the historical averaged block fee rate percentiles
   * @asyncSafe
   */
   public async $getHistoricalBlockFeeRates(div: number, interval: string | null, precise = false): Promise<any> {
    try {
      const avgFee = (index: number): string => precise
        ? `ROUND(AVG(JSON_EXTRACT(fee_span, '$[${index}]')), 3)`
        : `CAST(AVG(JSON_EXTRACT(fee_span, '$[${index}]')) as INT)`;

      let query = `SELECT
        CAST(AVG(height) as INT) as avgHeight,
        CAST(AVG(UNIX_TIMESTAMP(blockTimestamp)) as INT) as timestamp,
        ${avgFee(0)} as avgFee_0,
        ${avgFee(1)} as avgFee_10,
        ${avgFee(2)} as avgFee_25,
        ${avgFee(3)} as avgFee_50,
        ${avgFee(4)} as avgFee_75,
        ${avgFee(5)} as avgFee_90,
        ${avgFee(6)} as avgFee_100
      FROM blocks
      WHERE stale = 0`;

      if (interval !== null) {
        query += ` AND blockTimestamp BETWEEN DATE_SUB(NOW(), INTERVAL ${interval}) AND NOW()`;
      }

      query += ` GROUP BY UNIX_TIMESTAMP(blockTimestamp) DIV ${div}`;

      const [rows]: any = await DB.query(query);
      return rows;
    } catch (e) {
      logger.err('Cannot generate block fee rates history. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get the historical averaged block sizes and weights
   * @asyncSafe
   */
   public async $getHistoricalBlockSizesAndWeights(div: number, interval: string | null): Promise<{ sizes: any[], weights: any[] }> {
    try {
      let query = `SELECT
        CAST(AVG(height) as INT) as avgHeight,
        CAST(AVG(UNIX_TIMESTAMP(blockTimestamp)) as INT) as timestamp,
        CAST(AVG(size) as INT) as avgSize,
        CAST(AVG(weight) as INT) as avgWeight
      FROM blocks
      WHERE stale = 0`;

      if (interval !== null) {
        query += ` AND blockTimestamp BETWEEN DATE_SUB(NOW(), INTERVAL ${interval}) AND NOW()`;
      }

      query += ` GROUP BY UNIX_TIMESTAMP(blockTimestamp) DIV ${div}`;

      const [rows]: any = await DB.query(query);
      return {
        sizes: rows.map(row => ({ avgHeight: row.avgHeight, timestamp: row.timestamp, avgSize: row.avgSize })),
        weights: rows.map(row => ({ avgHeight: row.avgHeight, timestamp: row.timestamp, avgWeight: row.avgWeight })),
      };
    } catch (e) {
      logger.err('Cannot generate block size and weight history. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get a list of blocks that have been indexed
   * (includes stale blocks)
   * @asyncSafe
   */
  public async $getIndexedBlocks(): Promise<{ height: number, hash: string, stale: boolean }[]> {
    try {
      const [rows] = await DB.query(`SELECT height, hash, stale FROM blocks ORDER BY height DESC`) as RowDataPacket[][];
      return rows as { height: number, hash: string, stale: boolean }[];
    } catch (e) {
      logger.err('Cannot generate block size and weight history. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get a list of blocks that have not had CPFP data indexed
   * @asyncSafe
   */
   public async $getCPFPUnindexedBlocks(): Promise<number[]> {
    try {
      const blockchainInfo = await bitcoinClient.getBlockchainInfo();
      const currentBlockHeight = blockchainInfo.blocks;
      let indexingBlockAmount = Math.min(config.MEMPOOL.INDEXING_BLOCKS_AMOUNT, currentBlockHeight);
      if (indexingBlockAmount <= -1) {
        indexingBlockAmount = currentBlockHeight + 1;
      }
      const minHeight = Math.max(0, currentBlockHeight - indexingBlockAmount + 1);

      const [rows] = await DB.query(`
        SELECT height
        FROM compact_cpfp_clusters
        WHERE height <= ? AND height >= ?
        GROUP BY height
        ORDER BY height DESC;
      `, [currentBlockHeight, minHeight]) as RowDataPacket[][];

      const indexedHeights = {};
      rows.forEach((row) => { indexedHeights[row.height] = true; });
      const allHeights: number[] = Array.from(Array(currentBlockHeight - minHeight + 1).keys(), n => n + minHeight).reverse();
      const unindexedHeights = allHeights.filter(x => !indexedHeights[x]);

      return unindexedHeights;
    } catch (e) {
      logger.err('Cannot fetch CPFP unindexed blocks. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Return the oldest block  from a consecutive chain of block from the most recent one
   * @asyncSafe
   */
  public async $getOldestConsecutiveBlock(): Promise<any> {
    try {
      const [rows]: any = await DB.query(`SELECT height, UNIX_TIMESTAMP(blockTimestamp) as timestamp, difficulty, bits FROM blocks WHERE stale = 0 ORDER BY height DESC`);
      for (let i = 0; i < rows.length - 1; ++i) {
        if (rows[i].height - rows[i + 1].height > 1) {
          return rows[i];
        }
      }
      return rows[rows.length - 1];
    } catch (e) {
      logger.err('Cannot generate block size and weight history. Reason: ' + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Get all blocks which have not be linked to a price yet
   * @asyncSafe
   */
  public async $getBlocksWithoutPrice(): Promise<object[]> {
    try {
      const [rows]: any[] = await DB.query(`
        SELECT UNIX_TIMESTAMP(blocks.blockTimestamp) as timestamp, blocks.height
        FROM blocks
        LEFT JOIN blocks_prices ON blocks.height = blocks_prices.height
        LEFT JOIN prices ON blocks_prices.price_id = prices.id
        WHERE blocks_prices.height IS NULL
          OR prices.id IS NULL
        ORDER BY blocks.height
      `);
      return rows;
    } catch (e) {
      logger.err('Cannot get blocks height and timestamp from the db. Reason: ' + (e instanceof Error ? e.message : e));
      return [];
    }
  }

  /**
   * Save block price by batch
   * @asyncSafe
   */
   public async $saveBlockPrices(blockPrices: BlockPrice[]): Promise<void> {
    try {
      let query = `INSERT INTO blocks_prices(height, price_id) VALUES`;
      for (const price of blockPrices) {
        query += ` (${price.height}, ${price.priceId}),`;
      }
      query = query.slice(0, -1);
      query += ` ON DUPLICATE KEY UPDATE price_id = VALUES(price_id)`;
      await DB.query(query);
    } catch (e: any) {
      if (e.errno === 1062) { // ER_DUP_ENTRY - This scenario is possible upon node backend restart
        logger.debug(`Cannot save blocks prices for blocks [${blockPrices[0].height} to ${blockPrices[blockPrices.length - 1].height}] because it has already been indexed, ignoring`);
      } else {
        logger.err(`Cannot save blocks prices for blocks [${blockPrices[0].height} to ${blockPrices[blockPrices.length - 1].height}] into db. Reason: ` + (e instanceof Error ? e.message : e));
      }
    }
  }

  /**
   * Get all indexed blocsk with missing coinstatsindex data
   * @asyncSafe
   */
  public async $getBlocksMissingCoinStatsIndex(maxHeight: number, minHeight: number): Promise<any> {
    try {
      const [blocks] = await DB.query(`
        SELECT height, hash
        FROM blocks
        WHERE height >= ${minHeight} AND height <= ${maxHeight} AND
          (utxoset_size IS NULL OR total_input_amt IS NULL) AND stale = 0
      `);
      return blocks;
    } catch (e) {
      logger.err(`Cannot get blocks with missing coinstatsindex. Reason: ` + (e instanceof Error ? e.message : e));
      return [];
    }
  }

  /**
   * Get all indexed blocks with missing coinbase addresses
   * (includes stale blocks)
   * @asyncSafe
   */
  public async $getBlocksWithoutCoinbaseAddresses(): Promise<any> {
    try {
      const [blocks] = await DB.query(`
        SELECT height, hash, coinbase_addresses
        FROM blocks
        WHERE coinbase_addresses IS NULL AND
          coinbase_address IS NOT NULL
        ORDER BY height DESC
      `);
      return blocks;
    } catch (e) {
      logger.err(`Cannot get blocks with missing coinbase addresses. Reason: ` + (e instanceof Error ? e.message : e));
      return [];
    }
  }

  /**
   * Save indexed effective fee statistics
   *
   * @param id
   * @param feeStats
   * @asyncSafe
   */
  public async $saveEffectiveFeeStats(id: string, feeStats: EffectiveFeeStats): Promise<void> {
    try {
      await DB.query(`
        UPDATE blocks SET median_fee = ?, fee_span = ?
        WHERE hash = ?`,
        [feeStats.medianFee, JSON.stringify(feeStats.feeRange), id]
      );
    } catch (e) {
      logger.err(`Cannot update block fee stats. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Save coinbase addresses
   *
   * @param id
   * @param addresses
   * @asyncSafe
   */
  public async $saveCoinbaseAddresses(id: string, addresses: string[]): Promise<void> {
    try {
      await DB.query(`
        UPDATE blocks SET coinbase_addresses = ?
        WHERE hash = ?`,
        [JSON.stringify(addresses), id]
      );
    } catch (e) {
      logger.err(`Cannot update block coinbase addresses. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Save pool
   *
   * @param id
   * @param poolId
   * @asyncSafe
   */
  public async $savePool(id: string, poolId: number, connection?: PoolConnection): Promise<void> {
    try {
      await DB.query(`
        UPDATE blocks SET pool_id = ?, definition_hash = ?
        WHERE hash = ?`,
        [poolId, poolsUpdater.currentSha, id], 'debug', connection
      );
    } catch (e) {
      logger.err(`Cannot update block pool. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Save block first seen times
   *
   * @param results
   * @asyncSafe
   */
  public async $saveFirstSeenTimes(results: { hash: string; firstSeen: number | null }[]): Promise<void> {
    if (!results.length) {
      return;
    }
    const CHUNK_SIZE = 1000;
    for (let i = 0; i < results.length; i += CHUNK_SIZE) {
      const chunk = results.slice(i, i + CHUNK_SIZE);
      const params: Array<string | number> = [];
      const selects = chunk.map(() => 'SELECT ? AS hash, FROM_UNIXTIME(?) AS first_seen').join(' UNION ALL ');
      for (const { hash, firstSeen } of chunk) {
        params.push(hash, firstSeen === null ? 1 : firstSeen); // Sentinel value 1 indicates that we could not find first seen time
      }
      const query = `
        UPDATE blocks AS b
        JOIN (
          ${selects}
        ) AS updates ON updates.hash = b.hash
        SET b.first_seen = updates.first_seen
      `;
      try {
        await DB.query(query, params);
      } catch (e) {
        logger.err(`Cannot batch update block first seen times. Reason: ` + (e instanceof Error ? e.message : e));
        throw e;
      }
    }
  }

  /**
   * Get all blocks which do not have a first seen time yet
   * 
   * @param includeAlreadyTried Include blocks we have already tried to fetch first seen time for, identified by sentinel value 1
   */
  public async $getBlocksWithoutFirstSeen(includeAlreadyTried = false): Promise<{ hash: string; timestamp: number }[]> {
    try {
      const [rows]: any[] = await DB.query(`
        SELECT hash, UNIX_TIMESTAMP(blockTimestamp) as timestamp
        FROM blocks
        WHERE first_seen IS NULL
        ${includeAlreadyTried ? ' OR first_seen = FROM_UNIXTIME(1)' : ''}
      `);
      return rows;
    } catch (e: any) {
      logger.err(`Cannot fetch block first seen from db. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Change which block at a height belongs to the canonical chain
   *
   * @param hash
   * @param height
   */
  public async $setCanonicalBlockAtHeight(hash: string | null, height: number): Promise<void> {
    try {
      // do this first, so that we fail if the block hasn't actually been indexed yet
      if (hash) {
        await DB.query(`
          UPDATE blocks SET stale = 0
          WHERE hash = ?`,
          [hash]
        );
      }
      // all other blocks at this height must be stale
      await DB.query(`
        UPDATE blocks SET stale = 1
        WHERE height = ? AND hash != ?`,
        [height, hash ?? '']
      );
    } catch (e) {
      logger.err(`Cannot set canonical block at height. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Convert a mysql row block into a BlockExtended. Note that you
   * must provide the correct field into dbBlk object param
   *
   * @param dbBlk
   * @asyncUnsafe
   */
  private async formatDbBlockIntoExtendedBlock(dbBlk: DatabaseBlock): Promise<BlockExtended> {
    const blk: Partial<BlockExtended> = {};
    const extras: Partial<BlockExtension> = {};

    // IEsploraApi.Block
    blk.id = dbBlk.id;
    blk.height = dbBlk.height;
    blk.version = dbBlk.version;
    blk.timestamp = dbBlk.timestamp;
    blk.bits = dbBlk.bits;
    blk.nonce = dbBlk.nonce;
    blk.difficulty = dbBlk.difficulty;
    blk.merkle_root = dbBlk.merkle_root;
    blk.tx_count = dbBlk.tx_count;
    blk.size = dbBlk.size;
    blk.weight = dbBlk.weight;
    blk.previousblockhash = dbBlk.previousblockhash;
    blk.mediantime = dbBlk.mediantime;
    blk.indexVersion = dbBlk.index_version;
    blk.stale = dbBlk.stale;
    if (dbBlk.stale) {
      blk.canonical = await this.$getCanonicalBlockHashByHeight(dbBlk.height) || undefined;
    }
    // BlockExtension
    extras.totalFees = dbBlk.totalFees;
    extras.medianFee = dbBlk.medianFee;
    extras.feeRange = JSON.parse(dbBlk.feeRange);
    extras.reward = dbBlk.reward;
    extras.pool = {
      id: dbBlk.poolId,
      name: dbBlk.poolName,
      slug: dbBlk.poolSlug,
      minerNames: null,
    };
    extras.avgFee = dbBlk.avgFee;
    extras.avgFeeRate = dbBlk.avgFeeRate;
    extras.coinbaseRaw = dbBlk.coinbaseRaw;
    extras.coinbaseAddress = dbBlk.coinbaseAddress;
    extras.coinbaseAddresses = dbBlk.coinbaseAddresses ? JSON.parse(dbBlk.coinbaseAddresses) : [];
    extras.coinbaseSignature = dbBlk.coinbaseSignature;
    extras.coinbaseSignatureAscii = dbBlk.coinbaseSignatureAscii;
    extras.avgTxSize = dbBlk.avgTxSize;
    extras.totalInputs = dbBlk.totalInputs;
    extras.totalOutputs = dbBlk.totalOutputs;
    extras.totalOutputAmt = dbBlk.totalOutputAmt;
    extras.medianFeeAmt = dbBlk.medianFeeAmt;
    extras.feePercentiles = JSON.parse(dbBlk.feePercentiles);
    extras.segwitTotalTxs = dbBlk.segwitTotalTxs;
    extras.segwitTotalSize = dbBlk.segwitTotalSize;
    extras.segwitTotalWeight = dbBlk.segwitTotalWeight;
    extras.header = dbBlk.header,
    extras.utxoSetChange = dbBlk.utxoSetChange;
    extras.utxoSetSize = dbBlk.utxoSetSize;
    extras.totalInputAmt = dbBlk.totalInputAmt;
    extras.virtualSize = dbBlk.weight / 4.0;
    extras.coinbaseBip54 = dbBlk.coinbaseBip54;

    extras.firstSeen = this.parseFirstSeen(dbBlk.firstSeen);

    // Re-org can happen after indexing so we need to always get the
    // latest state from core
    extras.orphans = chainTips.getOrphanedBlocksAtHeight(dbBlk.height);

    // Match rate is not part of the blocks table, but it is part of APIs so we must include it
    extras.matchRate = null;
    extras.expectedFees = null;
    extras.expectedWeight = null;
    if (config.MEMPOOL.AUDIT) {
      if (dbBlk.matchRate != null) {
        extras.matchRate = dbBlk.matchRate;
        extras.expectedFees = dbBlk.expectedFees;
        extras.expectedWeight = dbBlk.expectedWeight;
      }
    }

    // If we're missing block summary related field, check if we can populate them on the fly now
    // This is for example triggered upon re-org
    if (Common.blocksSummariesIndexingEnabled() &&
      (extras.medianFeeAmt === null || extras.feePercentiles === null))
    {
      extras.feePercentiles = await BlocksSummariesRepository.$getFeePercentilesByBlockId(dbBlk.id);
      if (extras.feePercentiles === null) {
        let summary;
        let summaryVersion = 0;
        if (config.MEMPOOL.BACKEND === 'esplora') {
          const txs = (await bitcoinApi.$getTxsForBlock(dbBlk.id, dbBlk.stale)).map(tx => transactionUtils.extendTransaction(tx));
          summary = blocks.summarizeBlockTransactions(dbBlk.id, dbBlk.height, txs);
          summaryVersion = 1;
        } else {
          // Call Core RPC
          const block = await bitcoinClient.getBlock(dbBlk.id, 2);
          summary = blocks.summarizeBlock(block);
        }

        await BlocksSummariesRepository.$saveTransactions(dbBlk.height, dbBlk.id, summary.transactions, summaryVersion);
        extras.feePercentiles = await BlocksSummariesRepository.$getFeePercentilesByBlockId(dbBlk.id);
      }
      if (extras.feePercentiles !== null) {
        extras.medianFeeAmt = extras.feePercentiles[3];
        await this.$updateFeeAmounts(dbBlk.id, extras.feePercentiles, extras.medianFeeAmt);
      }
    }

    extras.pool.minerNames = this.getPoolMinerNames(extras.pool.name, extras.coinbaseRaw);
    extras.sv2 = isSv2Coinbase(extras.coinbaseRaw);

    blk.extras = <BlockExtension>extras;
    return <BlockExtended>blk;
  }

  private parseFirstSeen(dbFirstSeen: string): number | null {
    if (!config.CORE_RPC.DEBUG_LOG_PATH) {
      return null;
    }
    const firstSeen = parseFloat(dbFirstSeen);
    return firstSeen > 1 ? firstSeen : null; // Sentinel value 1 indicates that we could not find first seen time
  }

  private getPoolMinerNames(poolName: string, coinbaseRaw: string): string[] | null {
    if (poolName === 'OCEAN') {
      return parseDATUMTemplateCreator(coinbaseRaw);
    } else if (poolName === 'DMND') {
      return parseDMNDTemplateCreator(coinbaseRaw);
    }
    return null;
  }

  // Execute reindexing tasks & lazy schema migrations
  public async $migrateBlocks(): Promise<number> {
    let blocksMigrated = 0;
    blocksMigrated = await this.$migrateBlocksToV1();
    if (blocksMigrated > 0) {
      // return early, run the next migration on the next indexing loop
      return blocksMigrated;
    }
    return 0;
  }

  // migration to fix median fee bug
  /** @asyncSafe */
  private async $migrateBlocksToV1(): Promise<number> {
    let blocksMigrated = 0;
    try {
      // median fee bug only affects mmre-than-half but less-than-completely full blocks
      const minWeight = config.MEMPOOL.BLOCK_WEIGHT_UNITS / 2 - (config.MEMPOOL.BLOCK_WEIGHT_UNITS / 800);
      const maxWeight = config.MEMPOOL.BLOCK_WEIGHT_UNITS - (config.MEMPOOL.BLOCK_WEIGHT_UNITS / 400);
      const [rows]: any[] = await DB.query(`
        SELECT height, hash, index_version
        FROM blocks
        WHERE index_version < 1
          AND weight >= ?
          AND weight <= ?
        ORDER BY height DESC
      `, [minWeight, maxWeight]);
      const blocksToMigrate = rows.length;

      let timer = Date.now() / 1000;
      const startedAt = Date.now() / 1000;

      for (const row of rows) {
        // fetch block summary
        const transactions = await blocks.$getStrippedBlockTransactions(row.hash);
        // recalculate effective fee statistics using latest methodology
        const feeStats = Common.calcEffectiveFeeStatistics(transactions.map(tx => ({
          weight: tx.vsize * 4,
          effectiveFeePerVsize: tx.rate,
          txid: tx.txid,
          acceleration: tx.acc,
        })));

        // update block db
        await DB.query(`
          UPDATE blocks SET index_version = 1, median_fee = ?, fee_span = ?
          WHERE hash = ?`,
          [feeStats.medianFee, JSON.stringify(feeStats.feeRange), row.hash]
        );

        const elapsedSeconds = (Date.now() / 1000) - timer;
        if (elapsedSeconds > 5) {
          const runningFor = (Date.now() / 1000) - startedAt;
          const blockPerSeconds = blocksMigrated / elapsedSeconds;
          const progress = Math.round(blocksMigrated / blocksToMigrate * 10000) / 100;
          logger.debug(`Migrating blocks to version 1 | ~${blockPerSeconds.toFixed(2)} blocks/sec | height: ${row.height} | total: ${blocksMigrated}/${blocksToMigrate} (${progress}%) | elapsed: ${runningFor.toFixed(2)} seconds`);
          timer = Date.now() / 1000;
        }

        blocksMigrated++;
      }
      logger.notice(`Migrating blocks to version 1 completed: migrated ${blocksMigrated} blocks`);
    } catch (e) {
      logger.err(`Migrating blocks to version 1 failed. Trying again later. Reason: ${(e instanceof Error ? e.message : e)}`);
      throw e;
    }
    return blocksMigrated;
  }

  /** @asyncSafe */
  public async $getBlocksMissingBip54Tag(): Promise<{id: string, height: number, timestamp: number, stale: boolean}[]> {
    const timeFirstMainnetBip54Coinbase = 1771507776;
    const query = `SELECT 
    hash as id, 
    height,
    UNIX_TIMESTAMP(blocks.blockTimestamp) AS timestamp,
    stale
    FROM blocks
    where coinbase_bip_54 IS NULL AND
    height > 0 AND
    blockTimestamp >= FROM_UNIXTIME(${timeFirstMainnetBip54Coinbase})
    ORDER BY height DESC`;

    try {
      const [blocks]: any[] = await DB.query(query);

      return blocks.map((block) => ({
        ...block,
        stale: !!block.stale
      }));
    } catch (e) {
      logger.err(`Cannot get blocks with missing bip54 flag. Reason: ` + (e instanceof Error ? e.message : e));
    }

    return [];
  }

  public async $updateCoinbaseBip54(result: boolean, hash: string): Promise<void> {
    const query = `UPDATE blocks SET coinbase_bip_54 = ? WHERE hash = ?`;
    const params = [result, hash];

    try {
      await DB.query(query, params);
    } catch (e) {
      logger.err(`Couldn't update coinbaseBip54 field for block ${hash}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }
  /**
   * First canonical block at or after the metric's start date. Not memoized: an instance
   * still filling `blocks` backwards would otherwise cache a partial answer for good.
   * @asyncSafe
   */
  private async $getMinFeeRateStartHeight(): Promise<number> {
    try {
      const [rows]: any[] = await DB.query(
        `SELECT MIN(height) AS height FROM blocks WHERE blockTimestamp >= FROM_UNIXTIME(?) AND stale = 0`,
        [MIN_FEE_RATE_START_TIMESTAMP]
      );
      return rows[0]?.height ?? Number.MAX_SAFE_INTEGER;
    } catch (e) {
      logger.err(`Cannot resolve min_fee_rate start height. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  // Lowest height claimed in the current sweep. Passes resume below it, so blocks that
  // keep failing are retried on the next sweep instead of reselected straight away.
  private minFeeRateSweepCursor: number | null = null;

  /**
   * Blocks whose persisted metric is older than the current algorithm.
   * @asyncSafe
   */
  private async $getBlocksNeedingMinFeeRate(limit: number, belowHeight: number | null): Promise<{ height: number, hash: string }[]> {
    try {
      const startHeight = await this.$getMinFeeRateStartHeight();
      const [rows]: any[] = await DB.query(`
        SELECT height, hash
        FROM blocks
        WHERE min_fee_rate_version < ${MIN_FEE_RATE_VERSION}
          AND height >= ?
          AND height < ?
          AND blockTimestamp >= FROM_UNIXTIME(?)
          AND stale = 0
        ORDER BY height DESC
        LIMIT ?
      `, [startHeight, belowHeight ?? Number.MAX_SAFE_INTEGER, MIN_FEE_RATE_START_TIMESTAMP, limit]);
      return rows;
    } catch (e) {
      logger.err(`Cannot get blocks needing min_fee_rate. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Called when a block's acceleration set changes after the metric was computed.
   * @asyncSafe
   */
  public async $invalidateMinFeeRateAtHeight(height: number): Promise<void> {
    if (config.MEMPOOL.NETWORK !== 'mainnet') {
      return;
    }
    try {
      await DB.query(
        `UPDATE blocks SET min_fee_rate_version = 0 WHERE height = ? AND stale = 0`,
        [height]
      );
    } catch (e) {
      logger.err(`Cannot invalidate min_fee_rate at height ${height}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * The reorg counterpart: accelerations are dropped in bulk from a fork point.
   * @asyncSafe
   */
  public async $invalidateMinFeeRateFromHeight(height: number): Promise<void> {
    if (config.MEMPOOL.NETWORK !== 'mainnet') {
      return;
    }
    try {
      await DB.query(
        `UPDATE blocks SET min_fee_rate_version = 0 WHERE height >= ? AND stale = 0`,
        [height]
      );
    } catch (e) {
      logger.err(`Cannot invalidate min_fee_rate from height ${height}. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /** @asyncSafe */
  private async $updateMinFeeRate(height: number, hash: string, rate: number | null, seenAccelerations: number): Promise<void> {
    try {
      // Compare-and-set on the acceleration count read before computing. An acceleration
      // landing mid-computation invalidates the block; without this the stale result
      // would overwrite that invalidation and never be recomputed.
      await DB.query(
        `UPDATE blocks SET
          min_fee_rate = ?,
          min_fee_rate_version = ?
        WHERE height = ? AND hash = ?
          AND (SELECT COUNT(*) FROM accelerations WHERE height = ?) = ?`,
        [rate, MIN_FEE_RATE_VERSION, height, hash, height, seenAccelerations]
      );
    } catch (e) {
      logger.err(`Cannot update min_fee_rate for block ${height} (${hash}). Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /** `startDay` is a SQL expression, not a value: the interval variant needs NOW(). */
  private minFeeRateDaysCte(startDay: string, extraDayColumns = ''): string {
    return `
      WITH scoped AS (
        SELECT
          CAST(height AS SIGNED) AS height,
          min_fee_rate,
          min_fee_rate_version,
          FLOOR(UNIX_TIMESTAMP(blockTimestamp) / 86400) AS utcDay,
          UNIX_TIMESTAMP(median_timestamp) AS mtp
        FROM blocks
        WHERE stale = 0
          AND blockTimestamp >= FROM_UNIXTIME((${startDay} - 2) * 86400)
      ),
      gaps AS (
        -- Missing heights run from gapAfter + 1 to nextHeight - 1.
        SELECT height AS gapAfter, nextHeight
        FROM (
          SELECT height, LEAD(height) OVER (ORDER BY height) AS nextHeight
          FROM scoped
        ) sequence
        WHERE nextHeight IS NULL OR nextHeight <> height + 1
        UNION ALL
        -- Nothing is known about the blocks below the oldest one in scope.
        SELECT -1, MIN(height) FROM scoped
      ),
      -- Consensus stamps every block later than the median time past (MTP) of the one
      -- before it, and MTP never decreases with height, so no block above the first one
      -- whose MTP has passed the day can carry its date.
      closing AS (
        SELECT FLOOR(mtp / 86400) AS mtpDay, MIN(height) AS height
        FROM scoped
        GROUP BY mtpDay
      ),
      -- Consensus sets no such bound below, so this one is a margin: a block is assumed not
      -- to be stamped a full day past its own MTP (the most seen since 2017 is about 4h).
      opening AS (
        SELECT FLOOR(mtp / 86400) + 1 AS mtpDay, MAX(height) AS height
        FROM scoped
        GROUP BY mtpDay
      ),
      dayStats AS (
        SELECT
          utcDay,
          COUNT(*) AS blockCount,
          MIN(height) AS firstHeight,
          MAX(height) AS lastHeight,
          SUM(min_fee_rate_version = ${MIN_FEE_RATE_VERSION}) AS computed${extraDayColumns}
        FROM scoped
        GROUP BY utcDay
      ),
      -- Only heights above openHeight and up to closeHeight can carry the day's date.
      days AS (
        SELECT
          dayStats.*,
          (SELECT MIN(closing.height) FROM closing WHERE closing.mtpDay > dayStats.utcDay) AS closeHeight,
          LEAST(
            COALESCE((SELECT MAX(opening.height) FROM opening WHERE opening.mtpDay < dayStats.utcDay), -1),
            dayStats.firstHeight - 2
          ) AS openHeight
        FROM dayStats
      )`;
  }

  /**
   * A day is complete when every block in it is computed and no missing height could
   * carry its date. Timestamps are not monotonic in height, so the heights observed on
   * the day are not enough: a missing block above or below them may belong to it.
   */
  private static readonly MIN_FEE_RATE_DAY_IS_COMPLETE = `
    computed = blockCount
    AND days.closeHeight IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM gaps
      WHERE gaps.gapAfter + 1 < days.closeHeight
        AND (gaps.nextHeight IS NULL OR gaps.nextHeight - 1 > days.openHeight)
    )`;

  /**
   * First UTC day that can still gain blocks: the one holding the tip's median time past.
   * Consensus stamps every later block after it, so earlier days are settled; the wall
   * clock gives no such guarantee, a block found after midnight can carry yesterday's date.
   */
  private static readonly MIN_FEE_RATE_SETTLED_DAY = `(
    SELECT FLOOR(UNIX_TIMESTAMP(median_timestamp) / 86400)
    FROM blocks
    WHERE stale = 0
    ORDER BY height DESC
    LIMIT 1
  )`;

  /**
   * Per UTC calendar day (issue #6639). An incomplete day is withheld: its minimum
   * would be too high and indistinguishable from a real one. The gap test runs on the
   * global height sequence, since block timestamps are not monotonic in height.
   * @asyncSafe
   */
  public async $getMinFeeRatesByDay(interval: string | null): Promise<MinFeeRateDay[]> {
    try {
      // Snapped to a UTC day boundary: a raw DATE_SUB(NOW(), ...) would cut the oldest
      // bucket mid-day. The scan starts two days earlier, where the gap test looks for
      // blocks that could carry the first day's date.
      const startDay = interval === null
        ? `FLOOR(? / 86400)`
        : `GREATEST(
             FLOOR(? / 86400),
             FLOOR(UNIX_TIMESTAMP(DATE_SUB(NOW(), INTERVAL ${interval})) / 86400)
           )`;

      const query = `${this.minFeeRateDaysCte(startDay)},
        complete AS (
          SELECT utcDay FROM days WHERE ${BlocksRepository.MIN_FEE_RATE_DAY_IS_COMPLETE}
        ),
        ranked AS (
          SELECT
            height,
            min_fee_rate,
            utcDay,
            ROW_NUMBER() OVER (
              PARTITION BY utcDay
              ORDER BY min_fee_rate ASC, height ASC
            ) AS dailyRank
          FROM scoped
          WHERE min_fee_rate_version = ${MIN_FEE_RATE_VERSION}
            AND min_fee_rate IS NOT NULL
        )
        SELECT
          CAST(ranked.min_fee_rate AS DOUBLE) AS minRate,
          CAST(ranked.height AS SIGNED) AS minHeight,
          CAST(ranked.utcDay * 86400 AS SIGNED) AS timestamp
        FROM ranked
        JOIN complete ON complete.utcDay = ranked.utcDay
        WHERE ranked.dailyRank = 1
          AND ranked.utcDay >= ${startDay}
          AND ranked.utcDay < ${BlocksRepository.MIN_FEE_RATE_SETTLED_DAY}
        ORDER BY ranked.utcDay`;

      const [rows]: any = await DB.query(query, [
        MIN_FEE_RATE_START_TIMESTAMP,
        MIN_FEE_RATE_START_TIMESTAMP,
      ]);
      return rows;
    } catch (e) {
      logger.err(`Cannot generate min fee rates by day. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Counts exactly what $getMinFeeRatesByDay publishes, so it can never promise a
   * period the series does not cover. `firstDay` is the oldest published day: later than
   * MIN_FEE_RATE_START_TIMESTAMP when `blocks` is not indexed back that far.
   * @asyncSafe
   */
  public async $getMinFeeRateCoverage(): Promise<{ count: number, firstDay: number | null }> {
    try {
      const [rows]: any[] = await DB.query(`${this.minFeeRateDaysCte(`FLOOR(? / 86400)`, `,
          COUNT(min_fee_rate) AS rated`)}
        SELECT COUNT(*) AS count, CAST(MIN(utcDay) * 86400 AS SIGNED) AS firstDay
        FROM days
        WHERE ${BlocksRepository.MIN_FEE_RATE_DAY_IS_COMPLETE}
          AND rated > 0
          AND utcDay >= FLOOR(? / 86400)
          AND utcDay < ${BlocksRepository.MIN_FEE_RATE_SETTLED_DAY}
      `, [MIN_FEE_RATE_START_TIMESTAMP, MIN_FEE_RATE_START_TIMESTAMP]);
      return { count: rows[0]?.count || 0, firstDay: rows[0]?.firstDay ?? null };
    } catch (e) {
      logger.err(`Cannot count minimum fee rate days. Reason: ` + (e instanceof Error ? e.message : e));
      throw e;
    }
  }

  /**
   * Accelerations are passed as [] on purpose: one raising its package's template rate
   * would hide what this measures. Returns blocks claimed, not blocks computed.
   * @asyncSafe
   */
  public async $backfillMinFeeRate(): Promise<number> {
    let blocksClaimed = 0;
    let blocksProcessed = 0;
    let processedThisWindow = 0;
    try {
      let timer = Date.now() / 1000;
      const startedAt = Date.now() / 1000;

      const batch = await this.$getBlocksNeedingMinFeeRate(MIN_FEE_RATE_BATCH_SIZE, this.minFeeRateSweepCursor);
      blocksClaimed = batch.length;
      this.minFeeRateSweepCursor = batch.length >= MIN_FEE_RATE_BATCH_SIZE ? batch[batch.length - 1].height : null;
      for (const row of batch) {
        try {
          // Both backends, so prevouts and sigop costs are present when sizing the template.
          // A block whose inputs cannot be resolved throws and stays uncomputed, so its day
          // is withheld instead of published from a subset of the block.
          const transactions: MempoolTransactionExtended[] = (await bitcoinApi.$getTxsForBlock(row.hash, true))
            .map(tx => transactionUtils.extendMempoolTransaction(tx));
          if (!transactions.length) {
            throw new Error(`missing transaction data`);
          }

          const accelerated = await AccelerationRepository.$getAcceleratedTxidsAtHeight(row.height);

          const template = makeBlockTemplate(transactions, [], 1, Infinity, Infinity);
          const templateMap = new Map(template.map(tx => [tx.txid, tx]));

          // Every member of a CPFP package carries the package's effective fee rate, so
          // excluding only the accelerated child would leave its ancestors eligible.
          const acceleratedTxids = new Set(accelerated);
          for (const txid of accelerated) {
            for (const member of templateMap.get(txid)?.cluster ?? []) {
              acceleratedTxids.add(member);
            }
          }

          const orderedTxs: MinFeeRateTx[] = transactions.map(tx => ({
            txid: tx.txid,
            effectiveFeePerVsize: templateMap.get(tx.txid)?.effectiveFeePerVsize ?? 0,
          }));

          await this.$updateMinFeeRate(
            row.height, row.hash, computeMinFeeRate(orderedTxs, acceleratedTxids), accelerated.length);

          blocksProcessed++;
          processedThisWindow++;
        } catch (e) {
          logger.err(`Cannot backfill min_fee_rate for block ${row.height} (${row.hash}), skipping. Reason: ` + (e instanceof Error ? e.message : e));
        }

        const elapsedSeconds = (Date.now() / 1000) - timer;
        if (elapsedSeconds > 5) {
          const runningFor = (Date.now() / 1000) - startedAt;
          const blockPerSeconds = processedThisWindow / elapsedSeconds;
          logger.debug(`Backfilling min_fee_rate | ~${blockPerSeconds.toFixed(2)} blocks/sec | height: ${row.height} | total: ${blocksProcessed} | elapsed: ${runningFor.toFixed(2)} seconds`);
          timer = Date.now() / 1000;
          processedThisWindow = 0;
        }
      }

      if (blocksProcessed > 0) {
        logger.notice(`Backfilling min_fee_rate completed: processed ${blocksProcessed} blocks`);
      }
    } catch (e) {
      logger.err(`Backfilling min_fee_rate failed. Trying again later. Reason: ${(e instanceof Error ? e.message : e)}`);
      throw e;
    }
    return blocksClaimed;
  }
}

export default new BlocksRepository();
