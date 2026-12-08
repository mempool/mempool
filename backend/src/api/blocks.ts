import { isAxiosError } from 'axios';
import config from '../config';
import bitcoinApi, { bitcoinCoreApi } from './bitcoin/bitcoin-api-factory';
import logger from '../logger';
import memPool from './mempool';
import { BlockExtended, BlockExtension, BlockSummary, PoolTag, TransactionExtended, TransactionMinerInfo, CpfpSummary, MempoolTransactionExtended, TransactionClassified, BlockAudit, TransactionAudit, TransactionFlags } from '../mempool.interfaces';
import { Common } from './common';
import diskCache from './disk-cache';
import transactionUtils from './transaction-utils';
import bitcoinClient from './bitcoin/bitcoin-client';
import { IBitcoinApi } from './bitcoin/bitcoin-api.interface';
import { IEsploraApi } from './bitcoin/esplora-api.interface';
import poolsRepository from '../repositories/PoolsRepository';
import blocksRepository from '../repositories/BlocksRepository';
import loadingIndicators from './loading-indicators';
import BitcoinApi from './bitcoin/bitcoin-api';
import BlocksRepository from '../repositories/BlocksRepository';
import HashratesRepository from '../repositories/HashratesRepository';
import indexer from '../indexer';
import poolsParser from './pools-parser';
import BlocksSummariesRepository from '../repositories/BlocksSummariesRepository';
import BlocksAuditsRepository from '../repositories/BlocksAuditsRepository';
import cpfpRepository from '../repositories/CpfpRepository';
import mining from './mining/mining';
import DifficultyAdjustmentsRepository from '../repositories/DifficultyAdjustmentsRepository';
import PricesRepository from '../repositories/PricesRepository';
import priceUpdater from '../tasks/price-updater';
import chainTips from './chain-tips';
import websocketHandler from './websocket-handler';
import redisCache from './redis-cache';
import rbfCache from './rbf-cache';
import bitcoinSecondClient from './bitcoin/bitcoin-second-client';
import mempoolBlocks from './mempool-blocks';
import statistics from './statistics/statistics';
import { calcBitsDifference } from './difficulty-adjustment';
import AccelerationRepository from '../repositories/AccelerationRepository';
import { calculateGoodBlockCpfp } from './cpfp';
import blockProcessor, { BlockProcessingResult, detectTemplateAlgorithm, saveCpfpDataToCpfpSummary } from './block-processor';
import mempool from './mempool';
import CpfpRepository from '../repositories/CpfpRepository';
import { parseDATUMTemplateCreator, parseDMNDTemplateCreator } from '../utils/bitcoin-script';
import database from '../database';
import { getBlockFirstSeenFromLogs, getOldestLogTimestampFromLogs, scanLogsForBlocksFirstSeen } from '../utils/file-read';
import FlagValueRepository, { DataPerFlag, INDEXING_PRESETS, TARGET_FLAG_VALUES_VERSION } from '../repositories/FlagValueRepository';

class Blocks {
  private blocks: BlockExtended[] = [];
  private blockSummaries: BlockSummary[] = [];
  private currentBlockHeight = 0;
  private lastDifficultyAdjustmentTime = 0;
  private difficultyEpochStartHeight = -1; // epoch start the difficulty adjustment state was loaded from, -1 = stale
  private previousDifficultyRetarget = 0;
  private quarterEpochBlockTime: number | null = null;
  private newBlockCallbacks: ((block: BlockExtended, txIds: string[], transactions: TransactionExtended[]) => void)[] = [];
  private classifyingBlocks: boolean = false;
  private updatingBlocksMissingBip54Tag: boolean = false;
  private oldestCoreLogTimestamp: number | undefined | null = undefined;

  private mainLoopTimeout: number = 120000;
  private indexingFlagValues: boolean = false;
  private flagValuesDeleteQueue: number[]= [];

  constructor() { }

  public getBlocks(): BlockExtended[] {
    return this.blocks;
  }

  public setBlocks(blocks: BlockExtended[]) {
    this.blocks = blocks;
  }

  public getBlockSummaries(): BlockSummary[] {
    return this.blockSummaries;
  }

  public setBlockSummaries(blockSummaries: BlockSummary[]) {
    this.blockSummaries = blockSummaries;
  }

  public setNewBlockCallback(fn: (block: BlockExtended, txIds: string[], transactions: TransactionExtended[]) => void) {
    this.newBlockCallbacks.push(fn);
  }

  /**
   * Return the list of transaction for a block
   * @param blockHash
   * @param blockHeight
   * @param onlyCoinbase - Set to true if you only need the coinbase transaction
   * @param txIds - optional ordered list of transaction ids if already known
   * @param quiet - don't print non-essential logs
   * @param addMempoolData - calculate sigops etc
   * @returns Promise<TransactionExtended[]>
   *
   * @asyncUnsafe
   */
  private async $getTransactionsExtended(
    blockHash: string,
    blockHeight: number,
    blockTime: number,
    onlyCoinbase: boolean,
    txIds: string[] | null = null,
    quiet: boolean = false,
    addMempoolData: boolean = false,
    stale: boolean = false,
  ): Promise<TransactionExtended[]> {
    const isEsplora = config.MEMPOOL.BACKEND === 'esplora';
    const transactionMap: { [txid: string]: TransactionExtended } = {};

    if (!txIds) {
      txIds = await bitcoinApi.$getTxIdsForBlock(blockHash, stale);
    }

    const mempool = memPool.getMempool();
    let foundInMempool = 0;
    let totalFound = 0;
    const missing = 0;

    // Copy existing transactions from the mempool
    if (!onlyCoinbase) {
      for (const txid of txIds) {
        if (mempool[txid]) {
          mempool[txid].status = {
            confirmed: true,
            block_height: blockHeight,
            block_hash: blockHash,
            block_time: blockTime,
          };
          transactionMap[txid] = mempool[txid];
          foundInMempool++;
          totalFound++;
        }
      }
    }

    if (onlyCoinbase) {
      try {
        const coinbase = await transactionUtils.$getTransactionExtendedRetry(txIds[0], false, false, false, addMempoolData);
        if (coinbase && coinbase.vin[0].is_coinbase) {
          return [coinbase];
        } else {
          const msg = `Expected a coinbase tx, but the backend API returned something else`;
          logger.err(msg);
          throw new Error(msg);
        }
      } catch (e) {
        const msg = `Cannot fetch coinbase tx ${txIds[0]}. Reason: ` + (e instanceof Error ? e.message : e);
        logger.err(msg);
        // tolerate this error for stale blocks (the cb transaction won't be accessible via normal RPCs)
        if (!stale) {
          throw new Error(msg);
        }
      }
    }

    // Fetch remaining txs in bulk
    if ((isEsplora && (txIds.length - totalFound > 500)) || stale) {
      try {
        const rawTransactions = await bitcoinApi.$getTxsForBlock(blockHash, stale);
        for (const tx of rawTransactions) {
          if (!transactionMap[tx.txid]) {
            transactionMap[tx.txid] = addMempoolData ? transactionUtils.extendMempoolTransaction(tx) : transactionUtils.extendTransaction(tx);
            totalFound++;
          }
        }
      } catch (e) {
        logger.err(`Cannot fetch bulk txs for block ${blockHash}. Reason: ` + (e instanceof Error ? e.message : e));
      }
    }

    // Fetch remaining txs individually
    for (const txid of txIds.filter(txid => !transactionMap[txid])) {
      if (!quiet && (totalFound % (Math.round((txIds.length) / 10)) === 0 || totalFound + 1 === txIds.length)) { // Avoid log spam
        logger.debug(`Indexing tx ${totalFound + 1} of ${txIds.length} in block #${blockHeight}`);
      }
      try {
        const tx = await transactionUtils.$getTransactionExtendedRetry(txid, false, false, false, addMempoolData);
        transactionMap[txid] = tx;
        totalFound++;
      } catch (e) {
        const msg = `Cannot fetch tx ${txid}. Reason: ` + (e instanceof Error ? e.message : e);
        logger.err(msg);
        throw new Error(msg);
      }
    }

    if (!quiet) {
      logger.debug(`${foundInMempool} of ${txIds.length} found in mempool. ${totalFound - foundInMempool} fetched through backend service.`);
    }

    // Require the first transaction to be a coinbase
    const coinbase = transactionMap[txIds[0]];
    if (!coinbase || !coinbase.vin[0].is_coinbase) {
      const msg = `Expected first tx in a block to be a coinbase, but found something else`;
      logger.err(msg);
      throw new Error(msg);
    }

    // Require all transactions to be present
    if (txIds.some(txid => !transactionMap[txid])) {
      const msg = `Failed to fetch ${txIds.length - totalFound} transactions from block`;
      logger.err(msg);
      throw new Error(msg);
    }

    // Return list of transactions, preserving block order
    return txIds.map(txid => transactionMap[txid]);
  }

  /**
   * Return a block summary (list of stripped transactions)
   * @param block
   * @returns BlockSummary
   */
  public summarizeBlock(block: IBitcoinApi.VerboseBlock): BlockSummary {
    if (Common.isLiquid()) {
      block = this.convertLiquidFees(block);
    }
    const stripped = block.tx.map((tx: IBitcoinApi.VerboseTransaction) => {
      return {
        txid: tx.txid,
        vsize: tx.weight / 4,
        fee: tx.fee ? Math.round(tx.fee * 100000000) : 0,
        value: Math.round(tx.vout.reduce((acc, vout) => acc + (vout.value ? vout.value : 0), 0) * 100000000),
        flags: 0,
      };
    });

    return {
      id: block.hash,
      transactions: stripped
    };
  }

  public summarizeBlockTransactions(hash: string, height: number, transactions: TransactionExtended[]): BlockSummary {
    return {
      id: hash,
      transactions: Common.classifyTransactions(transactions, height),
    };
  }

  private convertLiquidFees(block: IBitcoinApi.VerboseBlock): IBitcoinApi.VerboseBlock {
    block.tx.forEach(tx => {
      if (!isFinite(Number(tx.fee))) {
        tx.fee = Object.values(tx.fee || {}).reduce((total, output) => total + output, 0);
      }
    });
    return block;
  }

  /**
   * Return a block with additional data (reward, coinbase, fees...)
   * @param block
   * @param transactions
   * @returns BlockExtended
   *
   * @asyncUnsafe
   */
  public async $getBlockExtended(block: IEsploraApi.Block, transactions: TransactionExtended[], providedPool?: PoolTag): Promise<BlockExtended> {
    const coinbaseTx = transactionUtils.stripCoinbaseTransaction(transactions[0]);

    const blk: Partial<BlockExtended> = Object.assign({}, block);
    const extras: Partial<BlockExtension> = {};

    extras.reward = transactions[0].vout.reduce((acc, curr) => acc + curr.value, 0);
    extras.coinbaseRaw = coinbaseTx.vin[0].scriptsig;
    extras.orphans = chainTips.getOrphanedBlocksAtHeight(blk.height);

    if (block.height === 0) {
      extras.medianFee = 0; // 50th percentiles
      extras.feeRange = [0, 0, 0, 0, 0, 0, 0];
      extras.totalFees = 0;
      extras.avgFee = 0;
      extras.avgFeeRate = 0;
      extras.utxoSetChange = 0;
      extras.avgTxSize = 0;
      extras.totalInputs = 0;
      extras.totalOutputs = 1;
      extras.totalOutputAmt = 0;
      extras.segwitTotalTxs = 0;
      extras.segwitTotalSize = 0;
      extras.segwitTotalWeight = 0;
    } else {
      const stats: IBitcoinApi.BlockStats = await this.$getBlockStats(block, transactions);
      let feeStats = {
        medianFee: stats.feerate_percentiles[2], // 50th percentiles
        feeRange: [stats.minfeerate, stats.feerate_percentiles, stats.maxfeerate].flat(),
      };
      if (transactions?.length > 1) {
        feeStats = Common.calcEffectiveFeeStatistics(transactions);
      }
      extras.medianFee = feeStats.medianFee;
      extras.feeRange = feeStats.feeRange;
      extras.totalFees = stats.totalfee;
      extras.avgFee = stats.avgfee;
      extras.avgFeeRate = stats.avgfeerate;
      extras.utxoSetChange = stats.utxo_increase;
      extras.avgTxSize = Math.round(stats.total_size / stats.txs * 100) * 0.01;
      extras.totalInputs = stats.ins;
      extras.totalOutputs = stats.outs;
      extras.totalOutputAmt = stats.total_out;
      extras.segwitTotalTxs = stats.swtxs;
      extras.segwitTotalSize = stats.swtotal_size;
      extras.segwitTotalWeight = stats.swtotal_weight;
    }

    if (Common.blocksSummariesIndexingEnabled()) {
      extras.feePercentiles = await BlocksSummariesRepository.$getFeePercentilesByBlockId(block.id);
      if (extras.feePercentiles !== null) {
        extras.medianFeeAmt = extras.feePercentiles[3];
      }
    }

    extras.virtualSize = block.weight / 4.0;
    if (coinbaseTx?.vout.length > 0) {
      extras.coinbaseAddress = coinbaseTx.vout[0].scriptpubkey_address ?? null;
      extras.coinbaseAddresses = [...new Set<string>(coinbaseTx.vout.map(v => v.scriptpubkey_address).filter(a => a) as string[])];
      extras.coinbaseSignature = coinbaseTx.vout[0].scriptpubkey_asm ?? null;
      extras.coinbaseSignatureAscii = transactionUtils.hex2ascii(coinbaseTx.vin[0].scriptsig) ?? null;
    } else {
      extras.coinbaseAddress = null;
      extras.coinbaseAddresses = null;
      extras.coinbaseSignature = null;
      extras.coinbaseSignatureAscii = null;
    }

    const header = await bitcoinClient.getBlockHeader(block.id, false);
    extras.header = header;

    const coinStatsIndex = indexer.isCoreIndexReady('coinstatsindex');
    if (coinStatsIndex !== null && coinStatsIndex.best_block_height >= block.height) {
      const txoutset = await bitcoinClient.getTxoutSetinfo('none', block.height);
      extras.utxoSetSize = txoutset.txouts,
      extras.totalInputAmt = Math.round(txoutset.block_info.prevout_spent * 100000000);
    } else {
      extras.utxoSetSize = null;
      extras.totalInputAmt = null;
    }

    if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK)) {
      let pool: PoolTag;
      if (providedPool) {
        pool = providedPool;
      } else if (coinbaseTx !== undefined) {
        pool = await this.$findBlockMiner(coinbaseTx);
      } else {
        if (config.DATABASE.ENABLED === true) {
          pool = await poolsRepository.$getUnknownPool();
        } else {
          pool = poolsParser.unknownPool;
        }
      }

      if (!pool) { // We should never have this situation in practise
        logger.warn(`Cannot assign pool to block ${blk.height} and 'unknown' pool does not exist. ` +
          `Check your "pools" table entries`);
      } else {
        extras.pool = {
          id: pool.uniqueId,
          name: pool.name,
          slug: pool.slug,
          minerNames: null,
        };

        if (extras.pool.name === 'OCEAN') {
          extras.pool.minerNames = parseDATUMTemplateCreator(extras.coinbaseRaw);
        } else if (extras.pool.name === 'DMND') {
          extras.pool.minerNames = parseDMNDTemplateCreator(extras.coinbaseRaw);
        }
      }

      extras.matchRate = null;
      extras.expectedFees = null;
      extras.expectedWeight = null;
      if (config.MEMPOOL.AUDIT) {
        const auditScore = await BlocksAuditsRepository.$getBlockAuditScore(block.id);
        if (auditScore != null) {
          extras.matchRate = auditScore.matchRate;
          extras.expectedFees = auditScore.expectedFees;
          extras.expectedWeight = auditScore.expectedWeight;
        }
      }

      extras.firstSeen = null;
      if (config.CORE_RPC.DEBUG_LOG_PATH) {
        const oldestLog = this.getOldestCoreLogTimestamp();
        if (oldestLog) {
          extras.firstSeen = getBlockFirstSeenFromLogs(block.id, block.timestamp, oldestLog);
        }
      }

      extras.coinbaseBip54 = Common.isBip54Coinbase(block, transactions[0]);
    }

    blk.extras = <BlockExtension>extras;
    return <BlockExtended>blk;
  }

  public async $getBlockStats(block: IEsploraApi.Block, transactions: TransactionExtended[]): Promise<IBitcoinApi.BlockStats> {
    if (!block.stale) {
      return bitcoinClient.getBlockStats(block.id);
    }

    // TODO: make these match the definitions used by the RPC response
    const totalFee = transactions.reduce((acc, tx) => acc + tx.fee, 0);
    const totalVsize = transactions.reduce((acc, tx) => acc + tx.vsize, 0);
    const totalReward = transactions[0].vout.reduce((acc, vout) => acc + vout.value, 0);
    const sortedByFee = [...transactions].sort((a, b) => a.fee - b.fee);
    const sortedByVsize = [...transactions].sort((a, b) => a.vsize - b.vsize);
    const sortedByFeerate = [...transactions].sort((a, b) => (a.fee / a.weight) - (b.fee / b.weight));
    const sortedFeerates = sortedByFeerate.map(tx => (tx.fee / (tx.weight / 4)));
    const avgfee = totalFee / transactions.length;
    const avgfeerate = totalFee / (block.weight / 4);
    const avgtxsize = totalVsize / transactions.length;
    const medianfee = sortedByFee[Math.floor(transactions.length / 2)].fee;
    const mediantime = block.timestamp;
    const mediantxsize = sortedByVsize[Math.floor(transactions.length / 2)].vsize;
    const minfee = sortedByFee[0].fee;
    const maxfee = sortedByFee[sortedByFee.length - 1].fee;
    const minfeerate = sortedFeerates[0];
    const maxfeerate = sortedFeerates[sortedFeerates.length - 1];
    const mintxsize = sortedByVsize[0].vsize;
    const maxtxsize = sortedByVsize[sortedByVsize.length - 1].vsize;
    const ins = transactions.reduce((acc, tx) => acc + tx.vin.length, 0);
    const outs = transactions.reduce((acc, tx) => acc + tx.vout.length, 0);
    const subsidy = totalReward - totalFee;
    const swtotal_size = 0;
    const swtotal_weight = 0;
    const swtxs = 0;
    const time = block.timestamp;
    const total_out = transactions.reduce((acc, tx) => acc + tx.vout.reduce((acc, vout) => acc + vout.value, 0), 0);
    const total_size = block.size;
    const total_weight = block.weight;
    const totalfee = totalFee;
    const txs = transactions.length;
    const utxo_increase = 0;
    const utxo_size_inc = 0;

    return {
      avgfee,
      avgfeerate,
      avgtxsize,
      blockhash: block.id,
      feerate_percentiles: [minfeerate, sortedFeerates[Math.floor(transactions.length / 4)], medianfee, sortedFeerates[Math.floor(transactions.length * 3 / 4)], maxfeerate],
      height: block.height,
      ins,
      maxfee,
      maxfeerate,
      maxtxsize,
      medianfee,
      mediantime,
      mediantxsize,
      minfee,
      minfeerate,
      mintxsize,
      outs,
      subsidy,
      swtotal_size,
      swtotal_weight,
      swtxs,
      time,
      total_out,
      total_size,
      total_weight,
      totalfee,
      txs,
      utxo_increase,
      utxo_size_inc,
    };
  }

  /**
   * Try to find which miner found the block
   * @param txMinerInfo
   * @returns
   *
   * @asyncUnsafe
   */
  private async $findBlockMiner(txMinerInfo: TransactionMinerInfo | undefined): Promise<PoolTag> {
    if (txMinerInfo === undefined || txMinerInfo.vout.length < 1) {
      if (config.DATABASE.ENABLED === true) {
        return await poolsRepository.$getUnknownPool();
      } else {
        return poolsParser.unknownPool;
      }
    }

    const addresses = txMinerInfo.vout.map((vout) => vout.scriptpubkey_address).filter(address => address) as string[];

    let pools: PoolTag[] = [];
    if (config.DATABASE.ENABLED === true) {
      pools = await poolsRepository.$getPools();
    } else {
      pools = poolsParser.miningPools;
    }

    const pool = poolsParser.matchBlockMiner(txMinerInfo.vin[0].scriptsig, addresses || [], pools);
    if (pool) {
      return pool;
    }

    if (config.DATABASE.ENABLED === true) {
      return await poolsRepository.$getUnknownPool();
    } else {
      return poolsParser.unknownPool;
    }
  }

  /** @asyncUnsafe */
  private async $applyBlockTransactionsToMempool(
    txIds: string[],
    transactions: MempoolTransactionExtended[]
  ): Promise<{ rbfTransactions: { [txid: string]: { replaced: MempoolTransactionExtended[], replacedBy: TransactionExtended }}}> {
    const _memPool = memPool.getMempool();

    const rbfTransactions = Common.findMinedRbfTransactions(transactions, memPool.getSpendMap());
    memPool.handleRbfTransactions(rbfTransactions);
    memPool.removeFromSpendMap(transactions);

    if (config.MEMPOOL.CLUSTER_MEMPOOL) {
      memPool.clusterMempool?.applyMempoolChange({
        added: [],
        removed: transactions,
        accelerations: mempool.getAccelerations(),
      });
    }

    for (const txId of txIds) {
      delete _memPool[txId];
      rbfCache.mined(txId);
    }
    redisCache.queueTransactionsForRemoval(txIds);

    let candidates;
    let transactionIds: string[];

    if (memPool.limitGBT) {
      const minFeeMempool = await bitcoinSecondClient.getRawMemPool();
      const minFeeTip = await bitcoinSecondClient.getBlockCount();
      candidates = memPool.getNextCandidates(minFeeMempool, minFeeTip, transactions);
      transactionIds = Object.keys(candidates?.txs || {});
    } else {
      candidates = undefined;
      transactionIds = Object.keys(memPool.getMempool());
    }

    if (config.MEMPOOL.CLUSTER_MEMPOOL) {
      const cmBlocks = mempool.clusterMempool?.getBlocks(config.MEMPOOL.MEMPOOL_BLOCKS_AMOUNT) ?? [];
      mempoolBlocks.processClusterMempoolBlocks(cmBlocks, _memPool, mempool.getAccelerations());
    } else if (config.MEMPOOL.RUST_GBT) {
      const added = memPool.limitGBT ? (candidates?.added || []) : [];
      const removed = memPool.limitGBT ? (candidates?.removed || []) : transactions;
      await mempoolBlocks.$rustUpdateBlockTemplates(transactionIds, _memPool, added, removed, candidates, true);
    } else {
      await mempoolBlocks.$makeBlockTemplates(transactionIds, _memPool, candidates, true, true);
    }

    return { rbfTransactions };
  }

  /** @asyncUnsafe */
  private async $saveBlockData(
    processingResult: BlockProcessingResult,
    timer: number
  ): Promise<void> {
    const blockExtended = processingResult.blockExtended;
    const cpfpSummary = processingResult.cpfpSummary;

    let latestPriceId;
    try {
      latestPriceId = await PricesRepository.$getLatestPriceId();
      this.updateTimerProgress(timer, `got latest price id ${this.currentBlockHeight}`);
    } catch (e) {
      logger.debug('failed to fetch latest price id from db: ' + (e instanceof Error ? e.message : e));
    }
    if (priceUpdater.historyInserted === true && latestPriceId !== null) {
      await blocksRepository.$saveBlockPrices([{
        height: blockExtended.height,
        priceId: latestPriceId,
      }]);
      this.updateTimerProgress(timer, `saved prices for ${this.currentBlockHeight}`);
    } else {
      logger.debug(`Cannot save block price for ${blockExtended.height} because the price updater hasnt completed yet. Trying again in 10 seconds.`, logger.tags.mining);
      indexer.scheduleSingleTask('blocksPrices', 10000);
    }

    if (Common.blocksSummariesIndexingEnabled() === true) {
      // indexes the summary as a side effect
      await this.$getStrippedBlockTransactions(blockExtended.id, true, false, cpfpSummary, blockExtended.height);
      this.updateTimerProgress(timer, `saved block summary for ${this.currentBlockHeight}`);
    }

    if (config.MEMPOOL.CPFP_INDEXING) {
      // can be slow, and isn't critical, so don't await
      void this.$saveCpfp(blockExtended.id, this.currentBlockHeight, cpfpSummary);
      this.updateTimerProgress(timer, `saved cpfp for ${this.currentBlockHeight}`);
    }

    if (processingResult.auditResult) {
      void BlocksSummariesRepository.$saveTemplate({
        height: blockExtended.height,
        template: {
          id: blockExtended.id,
          transactions: processingResult.auditResult.projectedBlocks[0].transactions,
        },
        version: 1,
      });
      this.updateTimerProgress(timer, `saved audit template for ${this.currentBlockHeight}`);

      void BlocksAuditsRepository.$saveAudit({
        version: 1,
        templateAlgorithm: processingResult.templateAlgorithm,
        time: blockExtended.timestamp,
        height: blockExtended.height,
        hash: blockExtended.id,
        unseenTxs: processingResult.auditResult.unseen,
        addedTxs: processingResult.auditResult.added,
        prioritizedTxs: processingResult.auditResult.prioritized,
        missingTxs: processingResult.auditResult.censored,
        freshTxs: processingResult.auditResult.fresh,
        sigopTxs: processingResult.auditResult.sigop,
        fullrbfTxs: processingResult.auditResult.fullrbf,
        acceleratedTxs: processingResult.auditResult.accelerated,
        matchRate: processingResult.auditResult.matchRate,
        expectedFees: processingResult.auditResult.expectedFees,
        expectedWeight: processingResult.auditResult.expectedWeight,
      });
      this.updateTimerProgress(timer, `saved audit results for ${this.currentBlockHeight}`);
    }
  }

  /**
   * [INDEXING] Index all blocks summaries for the block txs visualization
   */
  public async $generateBlocksSummariesDatabase(): Promise<void> {
    if (Common.blocksSummariesIndexingEnabled() === false) {
      return;
    }

    try {
      const blockchainInfo = await bitcoinClient.getBlockchainInfo();
      const currentBlockHeight = blockchainInfo.blocks;
      let indexingBlockAmount = Math.min(config.MEMPOOL.INDEXING_BLOCKS_AMOUNT, currentBlockHeight);
      if (indexingBlockAmount <= -1) {
        indexingBlockAmount = currentBlockHeight + 1;
      }
      const lastBlockToIndex = Math.max(0, currentBlockHeight - indexingBlockAmount + 1);

      // Get all indexed block hash
      const indexedBlocks = (await blocksRepository.$getIndexedBlocks()).filter(block => block.height >= lastBlockToIndex);
      const indexedBlockSummariesHashesArray = await BlocksSummariesRepository.$getIndexedSummariesId();

      const indexedBlockSummariesHashes = {}; // Use a map for faster seek during the indexing loop
      for (const hash of indexedBlockSummariesHashesArray) {
        indexedBlockSummariesHashes[hash] = true;
      }

      // Logging
      let newlyIndexed = 0;
      let totalIndexed = indexedBlockSummariesHashesArray.length;
      let indexedThisRun = 0;
      let timer = Date.now() / 1000;
      const startedAt = Date.now() / 1000;

      for (const block of indexedBlocks) {
        if (indexedBlockSummariesHashes[block.hash] === true) {
          continue;
        }

        // Logging
        const elapsedSeconds = (Date.now() / 1000) - timer;
        if (elapsedSeconds > 5) {
          const runningFor = (Date.now() / 1000) - startedAt;
          const blockPerSeconds = indexedThisRun / elapsedSeconds;
          const progress = Math.round(totalIndexed / indexedBlocks.length * 10000) / 100;
          logger.debug(`Indexing block summary for #${block.height} | ~${blockPerSeconds.toFixed(2)} blocks/sec | total: ${totalIndexed}/${indexedBlocks.length} (${progress}%) | elapsed: ${runningFor.toFixed(2)} seconds`, logger.tags.mining);
          timer = Date.now() / 1000;
          indexedThisRun = 0;
        }

        await this.$indexBlockSummary(block.hash, block.height, block.stale);

        // Logging
        indexedThisRun++;
        totalIndexed++;
        newlyIndexed++;
      }
      if (newlyIndexed > 0) {
        logger.notice(`Blocks summaries indexing completed: indexed ${newlyIndexed} blocks`, logger.tags.mining);
      } else {
        logger.debug(`Blocks summaries indexing completed: indexed ${newlyIndexed} blocks`, logger.tags.mining);
      }
    } catch (e) {
      logger.err(`Blocks summaries indexing failed. Trying again in 10 seconds. Reason: ${(e instanceof Error ? e.message : e)}`, logger.tags.mining);
      throw e;
    }
  }

  /**
   * [INDEXING] Index all blocks flag values for the goggles graph rendering
   *
   *  @asyncSafe
   */
  public async $generateFlagValuesDatabase(): Promise<void> {
    const MAX_BLOCKS_PERQUERY = 144;
    const INDEX_ACCELERATIONS = config.MEMPOOL.NETWORK === 'mainnet' && config.MEMPOOL_SERVICES.ACCELERATIONS;
    const canReclassify = Common.gogglesIndexingEnabled() && config.MEMPOOL.BACKEND === 'esplora';
    if (this.indexingFlagValues) {
      return;
    }

    if (Common.blocksSummariesIndexingEnabled() === false || Common.isLiquid()) {
      return;
    }

    this.indexingFlagValues = true;

    const tipOfSummaries = await BlocksSummariesRepository.$getTipIndexed();
    if (!tipOfSummaries) {
      this.indexingFlagValues = false;
      return;
    }

    let newlyIndexedBuckets = 0;
    let outdatedUpdatedBuckets = 0;
    let accFlagsUpdatedBuckets = 0;

    while (this.flagValuesDeleteQueue.length > 0) { // Deletion of in-queue heights due to reorg
      const deletionHeight = this.flagValuesDeleteQueue.shift();
      if (deletionHeight === undefined) {
        continue;
      }
      await FlagValueRepository.$deleteFlagValuesFromHeight(deletionHeight);
    }

    for (const preset of INDEXING_PRESETS) {
      let seedHeight = preset.retentionSpan > -1 ? tipOfSummaries - preset.retentionSpan : 0;
      if (config.MEMPOOL.INDEXING_BLOCKS_AMOUNT > 0) {
        seedHeight = Math.max(seedHeight, tipOfSummaries - config.MEMPOOL.INDEXING_BLOCKS_AMOUNT + 1);
      }
      const firstBucket = Math.floor((tipOfSummaries + 1) / preset.bucketSize) * preset.bucketSize - preset.bucketSize;
      const lastBucket = Math.max(0, Math.floor(seedHeight / preset.bucketSize) * preset.bucketSize);

      // Deletion of flag values out of retention span
      const tipAndTailOfFlagValues = await FlagValueRepository.$getTipAndTailIndexedByBucketSize(preset.bucketSize);
      if (tipAndTailOfFlagValues && lastBucket > tipAndTailOfFlagValues.tail) { // Drop buckets that fell out of block span
        logger.debug(`Deleting all the flag values ${preset.name} below height #${lastBucket}`, logger.tags.goggles);
        await FlagValueRepository.$deleteFlagValuesBelowHeight(lastBucket, preset.bucketSize);
      }

      if (firstBucket < lastBucket) {
        continue; // no complete bucket in range
      }

      const indexedBuckets = await FlagValueRepository.$getIndexedStartHeights(preset.bucketSize, firstBucket, lastBucket);
      let totalAccFlagsPerBucket: Record<string, number> | undefined = undefined;
      let nAccelerationsPerBucket: Record<string, number> = {};
      if (INDEX_ACCELERATIONS) {
        totalAccFlagsPerBucket = await FlagValueRepository.$getIndexedAccCountsPerStartHeight(preset.bucketSize);
        nAccelerationsPerBucket = await AccelerationRepository.$getAccelerationCountsPerBucket(preset.bucketSize, lastBucket - 1, firstBucket + preset.bucketSize - 1);
      }
      let upToDateBucketsCount = 0;
      for (const version of indexedBuckets.values()) {
        if (!canReclassify || version >= TARGET_FLAG_VALUES_VERSION) {
          upToDateBucketsCount++;
        }
      }

      logger.debug(`Processing and indexing flag values from #${firstBucket} to #${lastBucket} ${preset.name}`, logger.tags.goggles);

      let timer = Date.now() / 1000;
      const startedAt = Date.now() / 1000;
      let blocksComputedInTotal = 0;
      let blocksUpdatedInTotal = 0;
      let blocksComputedThisRun = 0;
      const blocksToCompute = Math.max(0, firstBucket + preset.bucketSize - lastBucket - (upToDateBucketsCount * preset.bucketSize));
      for (let bucketStart = firstBucket; bucketStart >= lastBucket; bucketStart -= preset.bucketSize) {
        const bucketFirstHeight = bucketStart + preset.bucketSize - 1;
        const bucketLastHeight = bucketStart - 1;

        const accFlagCountInBucket = totalAccFlagsPerBucket?.[bucketStart] ?? 0; // tx_count from flag_values database in bucket
        const nAccelerations = nAccelerationsPerBucket[bucketStart] ?? 0;
        const shortOnAccFlags = totalAccFlagsPerBucket !== undefined && accFlagCountInBucket < nAccelerations;
        const indexedVersion = indexedBuckets.get(bucketStart);
        const isBucketIndexed = indexedVersion !== undefined;
        const isOutdatedVersion = canReclassify && isBucketIndexed && indexedVersion < TARGET_FLAG_VALUES_VERSION;
        let isBucketIndexedAndShortInAcc = false;

        if (isBucketIndexed) {
          if (isOutdatedVersion) {
            logger.debug(`Re-indexing outdated ${preset.name} bucket #${bucketStart} (version ${indexedVersion} < ${TARGET_FLAG_VALUES_VERSION})`, logger.tags.goggles);
          } else if (shortOnAccFlags) {
            isBucketIndexedAndShortInAcc = true;
            logger.debug(`Adding acceleration flags to already indexed ${preset.name} bucket #${bucketStart}: ${accFlagCountInBucket}/${nAccelerations} accelerations flagged`, logger.tags.goggles);
          } else {
            continue; // already indexed at current version and doesn't need update of acc flags
          }
        }
        try {
          let step = bucketFirstHeight;

          const dataPerFlag: Record<string, DataPerFlag> = {};
          let sumTimestamps = 0;
          let nBlocks = 0;
          let incomplete = false;

          const isAccelerated = {};
          if (INDEX_ACCELERATIONS) {
            const txids = await AccelerationRepository.$getAccelerationsBetween(bucketLastHeight, bucketFirstHeight);
            for (const txid of txids) {
              isAccelerated[txid] = true;
            }
          }

          // Incrementalized logic capped by max blocks per query, not bucket size
          while (step > bucketLastHeight) {
            const blocksPerQuery = Math.min(step - bucketLastHeight, MAX_BLOCKS_PERQUERY);
            const cappedLastHeight = step - blocksPerQuery;

            const blocks = await BlocksSummariesRepository.$getSummariesBetweenHeights(step, cappedLastHeight);
            await Common.sleep$(250); // Don't query/index flag values too fast

            if (!blocks || blocks.length < blocksPerQuery) {
              incomplete = true;
              break; // Incomplete bucket
            }

            // Flag values processing
            for (const block of blocks) {
              for (const tx of JSON.parse(block.transactions)) {
                const flags = (isAccelerated[tx.txid] ? BigInt(tx.flags ?? 0) | TransactionFlags.acceleration : BigInt(tx.flags ?? 0)).toString();
                if (dataPerFlag[flags] === undefined) {
                  dataPerFlag[flags] = { txCount: 0, vSizeTotal: 0 };
                }
                dataPerFlag[flags].txCount++;
                dataPerFlag[flags].vSizeTotal += tx.vsize;
              }
              sumTimestamps += block.timestamp;
              if (isBucketIndexedAndShortInAcc) {
                blocksUpdatedInTotal++;
              } else {
                blocksComputedInTotal++;
              }
              blocksComputedThisRun++;
              nBlocks++;
            }

            // Logging
            const elapsedSeconds = (Date.now() / 1000) - timer;
            if (elapsedSeconds > 5) {
              const runningFor = (Date.now() / 1000) - startedAt;
              const blocksPerSecond = blocksComputedThisRun / elapsedSeconds;
              if (isBucketIndexedAndShortInAcc) {
                logger.debug(`Adding acceleration flags to ${preset.name} bucket #${bucketStart} | ${blocksUpdatedInTotal} blocks re-read | ~${blocksPerSecond.toFixed(2)} blocks/sec | elapsed: ${runningFor.toFixed(2)} seconds`, logger.tags.goggles);
              } else {
                const completion = blocksToCompute > 0 ? `${((blocksComputedInTotal / blocksToCompute) * 100).toFixed(2)}%` : 'n/a';
                logger.debug(`Indexing flag values ${preset.name} | ${blocksComputedInTotal}/${blocksToCompute} (${completion}) | ~${blocksPerSecond.toFixed(2)} blocks/sec | elapsed: ${runningFor.toFixed(2)} seconds`, logger.tags.goggles);
              }
              timer = Date.now() / 1000;
              blocksComputedThisRun = 0;
            }

            step -= blocksPerQuery;
          }

          if (incomplete) {
            continue;
          }

          const avgTimestamp = sumTimestamps / nBlocks;
          if (isBucketIndexed) {
            await FlagValueRepository.$updateFlagValues(preset.bucketSize, bucketStart, dataPerFlag, avgTimestamp, TARGET_FLAG_VALUES_VERSION);
            if (isOutdatedVersion) {
              outdatedUpdatedBuckets++;
            } else {
              accFlagsUpdatedBuckets++;
            }
          } else {
            await FlagValueRepository.$saveBatchFlagValues(preset.bucketSize, bucketStart, dataPerFlag, avgTimestamp, TARGET_FLAG_VALUES_VERSION);
            newlyIndexedBuckets++;
          }
          nBlocks = 0;
        } catch (e) {
          logger.err(`Failed to index flag values between #${bucketStart} and #${bucketStart + preset.bucketSize - 1}. Reason: ${(e instanceof Error ? e.message : e)}`, logger.tags.goggles);
        }
      }
      logger.debug(`Successfully indexed #${blocksComputedInTotal} blocks and re-read #${blocksUpdatedInTotal} blocks for acceleration flags ${preset.name} in ${((Date.now() / 1000) - startedAt).toFixed(2)} seconds`, logger.tags.goggles);
    }
    const summary = `Flag values indexing completed: indexed ${newlyIndexedBuckets} buckets, re-indexed ${outdatedUpdatedBuckets} outdated buckets, added acceleration flags to ${accFlagsUpdatedBuckets} buckets`;
    if (newlyIndexedBuckets > 0 || outdatedUpdatedBuckets > 0 || accFlagsUpdatedBuckets > 0) {
      logger.notice(summary, logger.tags.goggles);
    } else {
      logger.debug(summary, logger.tags.goggles);
    }
    this.indexingFlagValues = false;
  }

  /** @asyncUnsafe */
  public async $indexBlockSummary(hash: string, height: number, stale?: boolean): Promise<void> {
    if (config.MEMPOOL.BACKEND === 'esplora') {
      const txs = (await bitcoinApi.$getTxsForBlock(hash, stale)).map(tx => transactionUtils.extendMempoolTransaction(tx));
      const cpfpSummary = await this.$indexCPFP(hash, height, txs, stale);
      if (cpfpSummary) {
        await this.$getStrippedBlockTransactions(hash, true, true, cpfpSummary, height); // This will index the block summary
      }
    } else {
      await this.$getStrippedBlockTransactions(hash, true, true, undefined, height); // This will index the block summary
    }
  }

  /**
   * [INDEXING] Index transaction CPFP data for all blocks
   */
   public async $generateCPFPDatabase(): Promise<void> {
    if (Common.cpfpIndexingEnabled() === false) {
      return;
    }

    try {
      // Get all indexed block hash
      const unindexedBlockHeights = await blocksRepository.$getCPFPUnindexedBlocks();

      if (!unindexedBlockHeights?.length) {
        return;
      }

      logger.info(`Indexing cpfp data for ${unindexedBlockHeights.length} blocks`);

      // Logging
      let count = 0;
      let countThisRun = 0;
      let timer = Date.now() / 1000;
      const startedAt = Date.now() / 1000;
      for (const height of unindexedBlockHeights) {
        // Logging
        const hash = await bitcoinApi.$getBlockHash(height);
        const elapsedSeconds = (Date.now() / 1000) - timer;
        if (elapsedSeconds > 5) {
          const runningFor = (Date.now() / 1000) - startedAt;
          const blockPerSeconds = countThisRun / elapsedSeconds;
          const progress = Math.round(count / unindexedBlockHeights.length * 10000) / 100;
          logger.debug(`Indexing cpfp clusters for #${height} | ~${blockPerSeconds.toFixed(2)} blocks/sec | total: ${count}/${unindexedBlockHeights.length} (${progress}%) | elapsed: ${runningFor.toFixed(2)} seconds`);
          timer = Date.now() / 1000;
          countThisRun = 0;
        }

        await this.$indexCPFP(hash, height); // Calculate and save CPFP data for transactions in this block

        // Logging
        count++;
        countThisRun++;
      }
      logger.notice(`CPFP indexing completed: indexed ${count} blocks`);
    } catch (e) {
      logger.err(`CPFP indexing failed. Trying again in 10 seconds. Reason: ${(e instanceof Error ? e.message : e)}`);
      throw e;
    }
  }

  /**
   * [INDEXING] Index expected fees & weight for all audited blocks
   *
   * @asyncUnsafe
   */
  public async $generateAuditStats(): Promise<void> {
    const blockIds = await BlocksAuditsRepository.$getBlocksWithoutSummaries();
    if (!blockIds?.length) {
      return;
    }
    let timer = Date.now();
    let indexedThisRun = 0;
    let indexedTotal = 0;
    logger.debug(`Indexing ${blockIds.length} block audit details`);
    for (const hash of blockIds) {
      const summary = await BlocksSummariesRepository.$getTemplate(hash);
      let totalFees = 0;
      let totalWeight = 0;
      for (const tx of summary?.transactions || []) {
        totalFees += tx.fee;
        totalWeight += (tx.vsize * 4);
      }
      await BlocksAuditsRepository.$setSummary(hash, totalFees, totalWeight);
      const cachedBlock = this.blocks.find(block => block.id === hash);
      if (cachedBlock) {
        cachedBlock.extras.expectedFees = totalFees;
        cachedBlock.extras.expectedWeight = totalWeight;
      }

      indexedThisRun++;
      indexedTotal++;
      const elapsedSeconds = (Date.now() - timer) / 1000;
      if (elapsedSeconds > 5) {
        const blockPerSeconds = indexedThisRun / elapsedSeconds;
        logger.debug(`Indexed ${indexedTotal} / ${blockIds.length} block audit details (${blockPerSeconds.toFixed(1)}/s)`);
        timer = Date.now();
        indexedThisRun = 0;
      }
    }
    // expected_fees was just backfilled for these blocks, and that is what avgFeeDelta averages
    void mining.$rebuildPoolsStatsCache();
    logger.debug(`Indexing block audit details completed`);
  }

  /**
   * [INDEXING] Index transaction classification flags for Goggles
   *
   * @asyncSafe
   */
  public async $classifyBlocks(): Promise<void> {
    if (this.classifyingBlocks) {
      return;
    }
    this.classifyingBlocks = true;

    // classification requires an esplora backend
    if (!Common.gogglesIndexingEnabled() || config.MEMPOOL.BACKEND !== 'esplora') {
      this.classifyingBlocks = false;
      return;
    }

    const currentBlockHeight = this.getCurrentBlockHeight();

    const targetSummaryVersion: number = 1;
    const targetTemplateVersion: number = 1;

    const unclassifiedBlocksList = await BlocksSummariesRepository.$getSummariesBelowVersion(targetSummaryVersion);
    const unclassifiedTemplatesList = await BlocksSummariesRepository.$getTemplatesBelowVersion(targetTemplateVersion);

    // nothing to do
    if (!unclassifiedBlocksList?.length && !unclassifiedTemplatesList?.length) {
      this.classifyingBlocks = false;
      return;
    }

    let timer = Date.now();
    let indexedThisRun = 0;
    let indexedTotal = 0;

    const minHeight = Math.min(
      unclassifiedBlocksList[unclassifiedBlocksList.length - 1]?.height ?? Infinity,
      unclassifiedTemplatesList[unclassifiedTemplatesList.length - 1]?.height ?? Infinity,
    );
    const numToIndex = Math.max(
      unclassifiedBlocksList.length,
      unclassifiedTemplatesList.length,
    );

    const unclassifiedBlocks = {};
    const unclassifiedTemplates = {};
    for (const block of unclassifiedBlocksList) {
      unclassifiedBlocks[block.height] = block.id;
    }
    for (const template of unclassifiedTemplatesList) {
      unclassifiedTemplates[template.height] = template.id;
    }

    logger.debug(`Classifying blocks and templates from #${currentBlockHeight} to #${minHeight}`, logger.tags.goggles);

    for (let height = currentBlockHeight; height >= 0; height--) {
      try {
        let txs: MempoolTransactionExtended[] | null = null;
        if (unclassifiedBlocks[height]) {
          const blockHash = unclassifiedBlocks[height];
          // fetch transactions
          txs = (await bitcoinApi.$getTxsForBlock(blockHash, true)).map(tx => transactionUtils.extendMempoolTransaction(tx)) || [];
          // add CPFP
          const blockCpfpData = calculateGoodBlockCpfp(height, txs, []);
          const cpfpSummary = saveCpfpDataToCpfpSummary(txs, blockCpfpData);
          // classify
          const { transactions: classifiedTxs } = this.summarizeBlockTransactions(blockHash, height, cpfpSummary.transactions);
          await BlocksSummariesRepository.$saveTransactions(height, blockHash, classifiedTxs, 2);
          if (unclassifiedBlocks[height].version < 2 && targetSummaryVersion === 2) {
            const cpfpClusters = await CpfpRepository.$getClustersAt(height);
            if (!cpfpRepository.compareClusters(cpfpClusters, cpfpSummary.clusters)) {
              // CPFP clusters changed - update the compact_cpfp tables
              await CpfpRepository.$deleteClustersAt(height);
              await this.$saveCpfp(blockHash, height, cpfpSummary);
            }
          }
          await Common.sleep$(250);
        }
        if (unclassifiedTemplates[height]) {
          // classify template
          const blockHash = unclassifiedTemplates[height];
          const template = await BlocksSummariesRepository.$getTemplate(blockHash);
          const alreadyClassified = template?.transactions?.reduce((classified, tx) => (classified || tx.flags > 0), false);
          let classifiedTemplate = template?.transactions || [];
          if (!alreadyClassified) {
            const templateTxs: (TransactionExtended | TransactionClassified)[] = [];
            const blockTxMap: { [txid: string]: TransactionExtended } = {};
            for (const tx of (txs || [])) {
              blockTxMap[tx.txid] = tx;
            }
            for (const templateTx of (template?.transactions || [])) {
              let tx: TransactionExtended | null = blockTxMap[templateTx.txid];
              if (!tx) {
                try {
                  tx = await transactionUtils.$getTransactionExtended(templateTx.txid, false, true, false);
                } catch (e) {
                  // transaction probably not found
                }
              }
              templateTxs.push(tx || templateTx);
            }
            const blockCpfpData = calculateGoodBlockCpfp(height, templateTxs?.filter(tx => tx['effectiveFeePerVsize'] != null) as MempoolTransactionExtended[], []);
            const cpfpSummary = saveCpfpDataToCpfpSummary(templateTxs as MempoolTransactionExtended[], blockCpfpData);
            // classify
            const { transactions: classifiedTxs } = this.summarizeBlockTransactions(blockHash, height, cpfpSummary.transactions);
            const classifiedTxMap: { [txid: string]: TransactionClassified } = {};
            for (const tx of classifiedTxs) {
              classifiedTxMap[tx.txid] = tx;
            }
            classifiedTemplate = classifiedTemplate.map(tx => {
              if (classifiedTxMap[tx.txid]) {
                tx.flags = classifiedTxMap[tx.txid].flags || 0;
              }
              return tx;
            });
          }
          await BlocksSummariesRepository.$saveTemplate({ height, template: { id: blockHash, transactions: classifiedTemplate }, version: 1 });
          await Common.sleep$(250);
        }
      } catch (e) {
        logger.warn(`Failed to classify template or block summary at ${height}`, logger.tags.goggles);
      }

      // timing & logging
      if (unclassifiedBlocks[height] || unclassifiedTemplates[height]) {
        indexedThisRun++;
        indexedTotal++;
      }
      const elapsedSeconds = (Date.now() - timer) / 1000;
      if (elapsedSeconds > 5) {
        const perSecond = indexedThisRun / elapsedSeconds;
        logger.debug(`Classified #${height}: ${indexedTotal} / ${numToIndex} blocks (${perSecond.toFixed(1)}/s)`);
        timer = Date.now();
        indexedThisRun = 0;
      }
    }

    this.classifyingBlocks = false;
    if (unclassifiedBlocksList.length) {
      // rebuild any outdated flag_values buckets whose summaries are now reclassified
      void this.$generateFlagValuesDatabase();
    }
  }

  /** @asyncSafe */
  public async $updateBlocksMissingBip54Tag(): Promise<void> {
    if (this.updatingBlocksMissingBip54Tag) {
      return;
    }

    this.updatingBlocksMissingBip54Tag = true;

    if (!Common.indexingEnabled() || Common.isLiquid()) {
      return;
    }

    const blocksMissingCoinbaseBip54 = await BlocksRepository.$getBlocksMissingBip54Tag();

    if (!blocksMissingCoinbaseBip54.length) {
      this.updatingBlocksMissingBip54Tag = false;
      return;
   }

    let timer = Date.now();
    let updatedThisRun = 0;
    let updatedInTotal = 0;
    let numToUpdate = blocksMissingCoinbaseBip54.length;

    logger.debug(`Updating blocks missing bip54 tag from #${blocksMissingCoinbaseBip54[0].height} to #${blocksMissingCoinbaseBip54[blocksMissingCoinbaseBip54.length - 1].height}`, logger.tags.mining);
    for (const block of blocksMissingCoinbaseBip54) {
      try {
        let coinbaseTx: IEsploraApi.Transaction;
        if (block.stale) {
          coinbaseTx = await bitcoinCoreApi.$getCoinbaseTx(block.id);
        } else {
          try {
            coinbaseTx = await bitcoinApi.$getCoinbaseTx(block.id);
          } catch (e) {
            if (!isAxiosError(e) || e.response?.status !== 404) {
              throw e;
            }
            coinbaseTx = await bitcoinCoreApi.$getCoinbaseTx(block.id);
          }
        }

        const coinbaseBip54 = Common.isBip54Coinbase(block, coinbaseTx);
        if (coinbaseBip54 === null) {
          numToUpdate--;
          continue;
        }

        await BlocksRepository.$updateCoinbaseBip54(coinbaseBip54, block.id);
        updatedInTotal++;
        updatedThisRun++;

      } catch (e) {
        logger.warn(`Failed to update bip54 tag field in block #${block.height}. Reason: ` + (e instanceof Error ? e.message : e), logger.tags.mining);
      }

      const elapsedSeconds = (Date.now() - timer) / 1000;
      if (elapsedSeconds > 5) {
        const perSecond = updatedThisRun / elapsedSeconds;
        const progress = (updatedInTotal / numToUpdate) * 100;
        logger.debug(`Updated bip54 tag of #${block.height}: ${updatedInTotal} / ${numToUpdate}  (${progress.toFixed(2)}%) | ~${perSecond.toFixed(1)} blocks/s`, logger.tags.mining);
        timer = Date.now();
        updatedThisRun = 0;
      }

      await Common.sleep$(250); //Don't DoS the DB
    }
    logger.debug(`Update of blocks missing bip54 tag completed`, logger.tags.mining);

    this.updatingBlocksMissingBip54Tag = false;
  }

  /**
   * [INDEXING] Index missing coinbase addresses for all blocks
   */
  public async $indexCoinbaseAddresses(): Promise<void> {
    try {
      // Get all indexed block hash
      const unindexedBlocks = await blocksRepository.$getBlocksWithoutCoinbaseAddresses();

      if (!unindexedBlocks?.length) {
        return;
      }

      logger.info(`Indexing missing coinbase addresses for ${unindexedBlocks.length} blocks`);

      // Logging
      let count = 0;
      let countThisRun = 0;
      let timer = Date.now() / 1000;
      const startedAt = Date.now() / 1000;
      for (const { height, hash } of unindexedBlocks) {
        // Logging
        const elapsedSeconds = (Date.now() / 1000) - timer;
        if (elapsedSeconds > 5) {
          const runningFor = (Date.now() / 1000) - startedAt;
          const blockPerSeconds = countThisRun / elapsedSeconds;
          const progress = Math.round(count / unindexedBlocks.length * 10000) / 100;
          logger.debug(`Indexing coinbase addresses for #${height} | ~${blockPerSeconds.toFixed(2)} blocks/sec | total: ${count}/${unindexedBlocks.length} (${progress}%) | elapsed: ${runningFor.toFixed(2)} seconds`);
          timer = Date.now() / 1000;
          countThisRun = 0;
        }

        const coinbaseTx = await bitcoinApi.$getCoinbaseTx(hash);
        const addresses = new Set<string>(coinbaseTx.vout.map(v => v.scriptpubkey_address).filter(a => a) as string[]);
        await blocksRepository.$saveCoinbaseAddresses(hash, [...addresses]);

        // Logging
        count++;
        countThisRun++;
      }
      logger.notice(`coinbase addresses indexing completed: indexed ${count} blocks`);
    } catch (e) {
      logger.err(`coinbase addresses indexing failed. Trying again in 10 seconds. Reason: ${(e instanceof Error ? e.message : e)}`);
      throw e;
    }
  }

  /**
   * [INDEXING] Index all blocks metadata for the mining dashboard
   * @asyncSafe
   */
  public async $generateBlockDatabase(): Promise<boolean> {
    try {
      const blockchainInfo = await bitcoinClient.getBlockchainInfo();
      let currentBlockHeight = blockchainInfo.blocks;

      let indexingBlockAmount = Math.min(config.MEMPOOL.INDEXING_BLOCKS_AMOUNT, blockchainInfo.blocks);
      if (indexingBlockAmount <= -1) {
        indexingBlockAmount = currentBlockHeight + 1;
      }

      const lastBlockToIndex = Math.max(0, currentBlockHeight - indexingBlockAmount + 1);

      logger.debug(`Indexing blocks from #${currentBlockHeight} to #${lastBlockToIndex}`, logger.tags.mining);
      loadingIndicators.setProgress('block-indexing', 0);

      const chunkSize = 10000;
      let totalIndexed = await blocksRepository.$blockCountBetweenHeight(currentBlockHeight, lastBlockToIndex);
      let indexedThisRun = 0;
      let newlyIndexed = 0;
      const startedAt = Date.now() / 1000;
      let timer = Date.now() / 1000;

      while (currentBlockHeight >= lastBlockToIndex) {
        const endBlock = Math.max(0, lastBlockToIndex, currentBlockHeight - chunkSize + 1);

        const missingBlockHeights: number[] = await blocksRepository.$getMissingBlocksBetweenHeights(
          currentBlockHeight, endBlock);
        if (missingBlockHeights.length <= 0) {
          currentBlockHeight -= chunkSize;
          continue;
        }

        logger.info(`Indexing ${missingBlockHeights.length} blocks from #${currentBlockHeight} to #${endBlock}`, logger.tags.mining);

        for (const blockHeight of missingBlockHeights) {
          if (blockHeight < lastBlockToIndex) {
            break;
          }
          ++indexedThisRun;
          ++totalIndexed;
          const elapsedSeconds = (Date.now() / 1000) - timer;
          if (elapsedSeconds > 5 || blockHeight === lastBlockToIndex) {
            const runningFor = (Date.now() / 1000) - startedAt;
            const blockPerSeconds = indexedThisRun / elapsedSeconds;
            const progress = Math.round(totalIndexed / indexingBlockAmount * 10000) / 100;
            logger.debug(`Indexing block #${blockHeight} | ~${blockPerSeconds.toFixed(2)} blocks/sec | total: ${totalIndexed}/${indexingBlockAmount} (${progress.toFixed(2)}%) | elapsed: ${runningFor.toFixed(2)} seconds`, logger.tags.mining);
            timer = Date.now() / 1000;
            indexedThisRun = 0;
            loadingIndicators.setProgress('block-indexing', progress, false);
          }
          const blockHash = await bitcoinApi.$getBlockHash(blockHeight);
          const block: IEsploraApi.Block = await bitcoinApi.$getBlock(blockHash);
          const transactions = await this.$getTransactionsExtended(blockHash, block.height, block.timestamp, !block.stale, null, true, block.stale);
          const blockExtended = await this.$getBlockExtended(block, transactions);

          newlyIndexed++;
          await blocksRepository.$saveBlockInDatabase(blockExtended);
        }

        currentBlockHeight -= chunkSize;
      }
      if (newlyIndexed > 0) {
        logger.notice(`Block indexing completed: indexed ${newlyIndexed} blocks`, logger.tags.mining);
      } else {
        logger.debug(`Block indexing completed: indexed ${newlyIndexed} blocks`, logger.tags.mining);
      }
      loadingIndicators.setProgress('block-indexing', 100);
    } catch (e) {
      logger.err('Block indexing failed. Trying again in 10 seconds. Reason: ' + (e instanceof Error ? e.message : e), logger.tags.mining);
      loadingIndicators.setProgress('block-indexing', 100);
      throw e;
    }

    return await BlocksRepository.$validateChain();
  }

  /**
   * [INDEXING] Index all blocks first seen time from Bitcoin Core debug logs
   * 
   * @asyncUnsafe
   */
  public async $indexBlocksFirstSeen(): Promise<void> {
    const previous = this.oldestCoreLogTimestamp;
    const oldestLogTimestamp = this.getOldestCoreLogTimestamp(true);
    const hasLogFileChanged = previous !== undefined && oldestLogTimestamp !== previous;

    if (!oldestLogTimestamp) {
      return;
    }

    // If the log file changed since last run, re-try to index blocks marked with sentinel value
    const blocks = await BlocksRepository.$getBlocksWithoutFirstSeen(hasLogFileChanged);

    if (!blocks?.length) {
      return;
    }
    logger.debug(`Indexing ${blocks.length} block first seen times${hasLogFileChanged ? ' (log file changed since last run)' : ''}`);
    const startedAt = Date.now();
    const results = scanLogsForBlocksFirstSeen(blocks, oldestLogTimestamp);
    const foundCount = results.filter(result => result.firstSeen !== null).length;
    logger.debug(`Found first seen times of ${foundCount} / ${results.length} blocks in Core logs, saving to database...`);
    await BlocksRepository.$saveFirstSeenTimes(results);

    const blocksByHash = new Map<string, BlockExtended>(this.blocks.map<[string, BlockExtended]>(block => [block.id, block]));

    for (const { hash, firstSeen } of results) {
      const cachedBlock = blocksByHash.get(hash);
      if (cachedBlock?.extras) {
        cachedBlock.extras.firstSeen = firstSeen;
      }
    }
    chainTips.updateStaleBlocksFirstSeen(results);

    logger.debug(`Indexed ${foundCount} / ${blocks.length} block first seen times in ${((Date.now() - startedAt) / 1000).toFixed(2)} seconds`);
  }

  /** @asyncUnsafe */
  public async $updateBlocks(): Promise<number> {
    // warn if this run stalls the main loop for more than 2 minutes
    const timer = this.startTimer();

    diskCache.lock();

    let fastForwarded = false;
    let handledBlocks = 0;
    const lastBlockHeight = this.currentBlockHeight;
    const blockHeightTip = await bitcoinCoreApi.$getBlockHeightTip();
    this.updateTimerProgress(timer, 'got block height tip');

    if (this.blocks.length === 0) {
      this.currentBlockHeight = Math.max(blockHeightTip - config.MEMPOOL.INITIAL_BLOCKS_AMOUNT, -1);
    } else {
      this.currentBlockHeight = this.blocks[this.blocks.length - 1].height;
    }

    if (blockHeightTip - this.currentBlockHeight > config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 2) {
      logger.info(`${blockHeightTip - this.currentBlockHeight} blocks since tip. Fast forwarding to the ${config.MEMPOOL.INITIAL_BLOCKS_AMOUNT} recent blocks`);
      this.currentBlockHeight = blockHeightTip - config.MEMPOOL.INITIAL_BLOCKS_AMOUNT;
      fastForwarded = true;
      logger.info(`Re-indexing skipped blocks and corresponding hashrates data`);
      indexer.reindex(); // Make sure to index the skipped blocks #1619
      // the skipped blocks may include a retarget or a reorg of the epoch start
      this.difficultyEpochStartHeight = -1;
    }

    // (re)load the difficulty adjustment state on startup or after a fast-forward
    if (this.difficultyAdjustmentStateIsStale(this.currentBlockHeight)) {
      const blockchainInfo = await bitcoinClient.getBlockchainInfo();
      this.updateTimerProgress(timer, 'got blockchain info for difficulty adjustment');
      if (blockchainInfo.blocks === blockchainInfo.headers) {
        await this.$updateDifficultyAdjustmentState(this.currentBlockHeight, timer);
      } else {
        logger.debug(`Blockchain headers (${blockchainInfo.headers}) and blocks (${blockchainInfo.blocks}) not in sync. Waiting...`);
      }
    }

    const heightChanged = lastBlockHeight !== this.currentBlockHeight;
    // make sure to update the quarter epoch block time now if we won't do it inside the loop
    if (this.currentBlockHeight >= blockHeightTip && (heightChanged || this.quarterEpochBlockTime == null)) {
      await this.updateQuarterEpochBlockTime();
    }

    while (this.currentBlockHeight < blockHeightTip) {
      if (this.currentBlockHeight === 0) {
        this.currentBlockHeight = blockHeightTip;
        await this.updateQuarterEpochBlockTime();
      } else {
        this.currentBlockHeight++;
        await this.updateQuarterEpochBlockTime();
        logger.debug(`New block found (#${this.currentBlockHeight})!`);
      }

      this.updateTimerProgress(timer, `getting block data for ${this.currentBlockHeight}`);
      const blockHash = await bitcoinCoreApi.$getBlockHash(this.currentBlockHeight);
      const verboseBlock = await bitcoinClient.getBlock(blockHash, 2);
      const block = BitcoinApi.convertBlock(verboseBlock);
      const txIds: string[] = verboseBlock.tx.map(tx => tx.txid);
      const transactions = await this.$getTransactionsExtended(blockHash, block.height, block.timestamp, false, txIds, false, true) as MempoolTransactionExtended[];

      // fill in missing transaction fee data from verboseBlock
      for (let i = 0; i < transactions.length; i++) {
        if (!transactions[i].fee && transactions[i].txid === verboseBlock.tx[i].txid) {
          transactions[i].fee = (verboseBlock.tx[i].fee * 100_000_000) || 0;
        }
      }

      const pool = await this.$findBlockMiner(transactionUtils.stripCoinbaseTransaction(transactions[0]));
      const accelerations = mempool.getAccelerations();

      const processingResult = await blockProcessor.$processNewBlock(
        block,
        transactions,
        pool,
        accelerations
      );

      const blockExtended = processingResult.blockExtended;
      const blockSummary = processingResult.blockSummary;
      const cpfpSummary = processingResult.cpfpSummary;
      this.updateTimerProgress(timer, `got block data for ${this.currentBlockHeight}`);

      if (config.STATISTICS.ENABLED && config.DATABASE.ENABLED) {
        await statistics.runStatistics();
      }

      const { rbfTransactions } = await this.$applyBlockTransactionsToMempool(txIds, cpfpSummary.transactions);
      memPool.setRecentlyMined(block.id, block.previousblockhash, txIds);
      this.updateTimerProgress(timer, `applied mempool changes for ${this.currentBlockHeight}`);

      if (config.STATISTICS.ENABLED && config.DATABASE.ENABLED) {
        await statistics.runStatistics();
      }

      if (Common.indexingEnabled() && !fastForwarded) {
        await this.$handleReorgs(blockExtended, timer);
      }

      // a reorg not caught above (indexing disabled) shows as a gap in the block cache
      const lastCachedBlock = this.blocks[this.blocks.length - 1];
      if (lastCachedBlock && lastCachedBlock.height === block.height - 1 && lastCachedBlock.id !== block.previousblockhash) {
        this.difficultyEpochStartHeight = -1;
      }

      // new epoch or invalidated state: reload before the websocket broadcast
      if (this.difficultyAdjustmentStateIsStale(block.height)) {
        await this.$updateDifficultyAdjustmentState(block.height, timer, block);
      }

      await websocketHandler.handleNewBlock(blockExtended, txIds, cpfpSummary.transactions, rbfTransactions);
      this.updateTimerProgress(timer, `sent websocket updates for ${this.currentBlockHeight}`);

      if (Common.indexingEnabled()) {
        await blocksRepository.$saveBlockInDatabase(blockExtended);
        this.updateTimerProgress(timer, `saved ${this.currentBlockHeight} to database`);
        // marked now but rebuilt later: a scheduled task is dropped if one is already running,
        // and the mark is what makes that in-flight rebuild chain another one instead of
        // publishing a result that predates this block. The delay lets the block's audit row
        // land before the rebuild queries for it.
        mining.markPoolsStatsDirty();
        indexer.scheduleSingleTask('poolsStats', 30000);

        await AccelerationRepository.$indexAccelerationsForBlock(
          blockExtended,
          Object.values(accelerations),
          cpfpSummary.transactions
        );
        this.updateTimerProgress(timer, `indexed accelerations for ${this.currentBlockHeight}`);

        if (!fastForwarded) {
          await this.$saveBlockData(processingResult, timer);
        }
      }

      if (block.height % 2016 === 0 && Common.indexingEnabled()) {
        if (Number.isFinite(this.previousDifficultyRetarget)) {
          await DifficultyAdjustmentsRepository.$saveAdjustments({
            time: block.timestamp,
            height: block.height,
            difficulty: block.difficulty,
            // previousDifficultyRetarget is a +- percentage, +100 returns to positive, /100 returns to ratio.
            // Instead of actually doing /100, just reduce the multiplier.
            adjustment: Math.round((this.previousDifficultyRetarget + 100) * 10000) / 1000000, // Remove float point noise
          });
          this.updateTimerProgress(timer, `saved difficulty adjustment for ${this.currentBlockHeight}`);
        } else {
          // the column is NOT NULL; the indexer fills the row from the difficulty ratio instead
          logger.warn(`Not saving the difficulty adjustment at block #${block.height} (unknown change), the indexer will compute it from the difficulty ratio`, logger.tags.mining);
        }
      }

      // skip updating the orphan block cache if we've fallen behind the chain tip
      if (this.currentBlockHeight >= blockHeightTip - 2) {
        this.updateTimerProgress(timer, `getting orphaned blocks for ${this.currentBlockHeight}`);
        await chainTips.updateOrphanedBlocks();
      }

      this.blocks.push(blockExtended);
      if (this.blocks.length > config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 4) {
        this.blocks = this.blocks.slice(-config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 4);
      }
      blockSummary.transactions.forEach(tx => {
        delete tx.acc;
      });
      this.blockSummaries.push(blockSummary);
      if (this.blockSummaries.length > config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 4) {
        this.blockSummaries = this.blockSummaries.slice(-config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 4);
      }

      if (this.newBlockCallbacks.length) {
        this.newBlockCallbacks.forEach((cb) => cb(blockExtended, txIds, transactions));
      }
      if (config.MEMPOOL.CACHE_ENABLED && !memPool.hasPriority() && (block.height % config.MEMPOOL.DISK_CACHE_BLOCK_INTERVAL === 0)) {
        void diskCache.$saveCacheToDisk();
      }

      // Update Redis cache
      if (config.REDIS.ENABLED) {
        await redisCache.$updateBlocks(this.blocks);
        await redisCache.$updateBlockSummaries(this.blockSummaries);
        await redisCache.$removeTransactions();
        await rbfCache.updateCache();
      }

      handledBlocks++;
    }

    diskCache.unlock();

    this.clearTimer(timer);

    return handledBlocks;
  }

  private startTimer() {
    const state: any = {
      start: Date.now(),
      progress: 'begin $updateBlocks',
      timer: null,
    };
    state.timer = setTimeout(() => {
      logger.err(`$updateBlocks stalled at "${state.progress}"`);
    }, this.mainLoopTimeout);
    return state;
  }

  private updateTimerProgress(state, msg): void {
    state.progress = msg;
  }

  private clearTimer(state): void {
    if (state.timer) {
      clearTimeout(state.timer);
    }
  }

  private getDifficultyEpochStartHeight(height: number): number {
    const h = Math.max(0, height);
    return h - (h % 2016);
  }

  /** true if `height` is in a different epoch than the loaded difficulty adjustment state */
  private difficultyAdjustmentStateIsStale(height: number): boolean {
    return this.difficultyEpochStartHeight !== this.getDifficultyEpochStartHeight(height);
  }

  /**
   * Difficulty change (%) between two consecutive epoch-start blocks, or NaN when it can't be
   * computed (Liquid, or an exponent gap of 2+: impossible on mainnet, routine on testnet3).
   */
  private calcPreviousRetarget(oldBits: number, newBits: number): number {
    if (['liquid', 'liquidtestnet'].includes(config.MEMPOOL.NETWORK)) {
      return NaN;
    }
    try {
      return calcBitsDifference(oldBits, newBits);
    } catch (e) {
      logger.warn(`Cannot compute the difficulty change from bits 0x${oldBits.toString(16)} to 0x${newBits.toString(16)}: ${e instanceof Error ? e.message : e}`);
      return NaN;
    }
  }

  /**
   * (Re)load the difficulty adjustment state for the epoch containing `height` from Core:
   * the epoch-start block (or `epochStartBlock` if the caller has it) and the one before it.
   *
   * @asyncUnsafe
   */
  private async $updateDifficultyAdjustmentState(height: number, timer: any, epochStartBlock?: IEsploraApi.Block): Promise<void> {
    const epochStartHeight = this.getDifficultyEpochStartHeight(height);
    let block: IEsploraApi.Block;
    if (epochStartBlock && epochStartBlock.height === epochStartHeight) {
      block = epochStartBlock;
    } else {
      const blockHash = await bitcoinCoreApi.$getBlockHash(epochStartHeight);
      this.updateTimerProgress(timer, `got block hash ${epochStartHeight} for difficulty adjustment`);
      block = await bitcoinCoreApi.$getBlock(blockHash);
      this.updateTimerProgress(timer, `got block ${epochStartHeight} for difficulty adjustment`);
    }

    let previousRetarget = this.previousDifficultyRetarget;
    if (epochStartHeight >= 2016) {
      const previousPeriodBlockHash = await bitcoinCoreApi.$getBlockHash(epochStartHeight - 2016);
      this.updateTimerProgress(timer, `got block hash ${epochStartHeight - 2016} for difficulty adjustment`);
      const previousPeriodBlock: IEsploraApi.Block = await bitcoinCoreApi.$getBlock(previousPeriodBlockHash);
      this.updateTimerProgress(timer, `got block ${epochStartHeight - 2016} for difficulty adjustment`);
      previousRetarget = this.calcPreviousRetarget(previousPeriodBlock.bits, block.bits);
    }

    this.lastDifficultyAdjustmentTime = block.timestamp;
    this.previousDifficultyRetarget = previousRetarget;
    this.difficultyEpochStartHeight = epochStartHeight;
    logger.debug(`Difficulty adjustment state set from block #${epochStartHeight} (previous retarget: ${previousRetarget.toFixed(2)}%)`);
  }

  /** @asyncUnsafe */
  private async updateQuarterEpochBlockTime(): Promise<void> {
    if (this.currentBlockHeight >= 503) {
      try {
        const quarterEpochBlockHash = await bitcoinApi.$getBlockHash(this.currentBlockHeight - 503);
        const quarterEpochBlock = await bitcoinApi.$getBlock(quarterEpochBlockHash);
        this.quarterEpochBlockTime = quarterEpochBlock?.timestamp;
      } catch (e) {
      this.quarterEpochBlockTime = null;
        logger.warn('failed to update last epoch block time: ' + (e instanceof Error ? e.message : e));
      }
    }
  }

  /**
   * Index a block if it's missing from the database. Returns the block after indexing
   * @asyncUnsafe
   */
  public async $indexBlockByHeight(height: number, skipDb = false): Promise<BlockExtended> {
    if (Common.indexingEnabled() && !skipDb) {
      const dbBlock = await blocksRepository.$getBlockByHeight(height);
      if (dbBlock !== null) {
        return dbBlock;
      }
    }
    // not already indexed
    const hash = await bitcoinApi.$getBlockHash(height);
    return this.$indexBlock(hash);
  }

  /** @asyncUnsafe */
  private async $handleReorgs(blockExtended: BlockExtended, timer: any): Promise<void> {
    let forkTail = blockExtended;
    let currentlyIndexed = await blocksRepository.$getBlockByHeight(forkTail.height - 1);
    this.updateTimerProgress(timer, `got block by height at previous tip ${forkTail.height - 1}`);

    // previous blockhash is not what we expected: there has been a reorg
    if (currentlyIndexed !== null && forkTail.previousblockhash !== currentlyIndexed.id) {
      logger.warn(`Chain divergence detected at block ${blockExtended.height}, re-indexing most recent data`, logger.tags.mining);
      // the reorg may replace the epoch start: invalidate now so the loop reloads even if the repair fails
      this.difficultyEpochStartHeight = -1;
      this.updateTimerProgress(timer, `reconnecting diverged chain from ${this.currentBlockHeight}`);
      const newBlocks: BlockExtended[] = [];
    // walk back along the chain until we reach the fork point
      while (currentlyIndexed !== null && forkTail.previousblockhash !== currentlyIndexed.id) {
        const newBlock = await this.$indexBlock(forkTail.previousblockhash);
        await blocksRepository.$setCanonicalBlockAtHeight(newBlock.id, newBlock.height);
        newBlocks.push(newBlock);
        this.updateTimerProgress(timer, `reindexed block at ${newBlock.height} (${newBlock.id})`);
        let newCpfpSummary;
        if (config.MEMPOOL.CPFP_INDEXING) {
          newCpfpSummary = await this.$indexCPFP(newBlock.id, newBlock.height);
          this.updateTimerProgress(timer, `reindexed block cpfp`);
        }
        await this.$getStrippedBlockTransactions(newBlock.id, true, true, newCpfpSummary, newBlock.height);
        this.updateTimerProgress(timer, `reindexed block summary`);

        forkTail = newBlock;
        currentlyIndexed = await blocksRepository.$getBlockByHeight(forkTail.height - 1);
        this.updateTimerProgress(timer, `got block by height for ${forkTail.height - 1}`);
      }

      // rebuild the block cache
      let currentBlock = forkTail;
      const cachedBlocksByHash = {};
      for (const cached of this.blocks) {
        cachedBlocksByHash[cached.id] = cached;
      }
      while (currentBlock.height > 0 && newBlocks.length < (config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 4)) {
        const newBlock = cachedBlocksByHash[currentBlock.previousblockhash] || await blocksRepository.$getBlockByHash(currentBlock.previousblockhash);
        if (newBlock) {
          newBlocks.push(newBlock);
          currentBlock = newBlock;
        } else {
          break;
        }
      }
      this.updateTimerProgress(timer, `rebuilt block cache`);

      // force re-indexing of block-related data
      await HashratesRepository.$deleteHashratesFromTimestamp(forkTail.timestamp - 604800);
      await DifficultyAdjustmentsRepository.$deleteAdjustementsFromHeight(forkTail.height);
      await cpfpRepository.$deleteClustersFrom(forkTail.height);
      await AccelerationRepository.$deleteAccelerationsFrom(forkTail.height);
      this.flagValuesDeleteQueue.push(forkTail.height);
      chainTips.clearOrphanCacheAboveHeight(forkTail.height);
      void mining.$rebuildPoolsStatsCache();
      this.updateTimerProgress(timer, `deleted stale block data`);

      this.blocks = newBlocks.reverse();
      if (this.blocks.length > config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 4) {
        this.blocks = this.blocks.slice(-config.MEMPOOL.INITIAL_BLOCKS_AMOUNT * 4);
      }
      this.updateTimerProgress(timer, `connected new best chain from ${forkTail.height} to ${this.currentBlockHeight}`);

      await mining.$indexDifficultyAdjustments();
      this.updateTimerProgress(timer, `reindexed difficulty adjustments`);
      logger.info(`Re-indexed ${this.currentBlockHeight - forkTail.height} blocks and summaries. Also re-indexed the last difficulty adjustments. Will re-index latest hashrates in a few seconds.`, logger.tags.mining);
      indexer.reindex();

      // reload before clients hear about the reorg; not fatal, the loop retries a failed reload
      try {
        await this.$updateDifficultyAdjustmentState(blockExtended.height, timer, blockExtended);
        this.updateTimerProgress(timer, `reloaded difficulty adjustment state`);
      } catch (e) {
        logger.warn(`Failed to reload the difficulty adjustment state after the reorg at block #${blockExtended.height}, will retry: ${e instanceof Error ? e.message : e}`, logger.tags.mining);
      }

      websocketHandler.handleReorg();
    }
  }

  /**
   * Index a block if it's missing from the database. Returns the block after indexing
   *
   * @asyncUnsafe
   */
  public async $indexBlock(hash: string, block?: IEsploraApi.Block, skipDb = false): Promise<BlockExtended> {
    if (Common.indexingEnabled() && !skipDb) {
      const dbBlock = await blocksRepository.$getBlockByHash(hash);
      if (dbBlock !== null) {
        return dbBlock;
      }
    }

    if (!block) {
      // dont' bother trying to fetch orphan blocks from esplora
      block = await (chainTips.isOrphaned(hash) ? bitcoinCoreApi.$getBlock(hash) : bitcoinApi.$getBlock(hash));
    }

    const transactions = await this.$getTransactionsExtended(hash, block.height, block.timestamp, !block.stale, null, false, false, block.stale);
    const blockExtended = await this.$getBlockExtended(block, transactions);
    if (block.stale) {
      blockExtended.canonical = await bitcoinApi.$getBlockHash(block.height);
    }

    if (Common.indexingEnabled()) {
      await blocksRepository.$saveBlockInDatabase(blockExtended);
    }

    return blockExtended;
  }

  /**
   * Get one block by its hash
   * @asyncUnsafe
   */
  public async $getBlock(hash: string, skipMemoryCache: boolean = false): Promise<BlockExtended | IEsploraApi.Block> {
    // Check the memory cache
    if (!skipMemoryCache) {
      const blockByHash = this.getBlocks().find((b) => b.id === hash);
      if (blockByHash) {
        return blockByHash;
      }
    }

    // Not Bitcoin network, return the block as it from the bitcoin backend
    if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK) === false) {
      return await bitcoinCoreApi.$getBlock(hash);
    }

    // Bitcoin network, add our custom data on top
    return await this.$indexBlock(hash);
  }

  /** @asyncUnsafe */
  public async $getStrippedBlockTransactions(hash: string, skipMemoryCache = false,
    skipDBLookup = false, cpfpSummary?: CpfpSummary, blockHeight?: number): Promise<TransactionClassified[]>
  {
    if (skipMemoryCache === false) {
      // Check the memory cache
      const cachedSummary = this.getBlockSummaries().find((b) => b.id === hash);
      if (cachedSummary?.transactions?.length) {
        return cachedSummary.transactions;
      }
    }

    // Check if it's indexed in db
    if (skipDBLookup === false && Common.blocksSummariesIndexingEnabled() === true) {
      const indexedSummary = await BlocksSummariesRepository.$getByBlockId(hash);
      if (indexedSummary !== undefined && indexedSummary?.transactions?.length) {
        return indexedSummary.transactions;
      }
    }

    let height = blockHeight;
    if (height == null) {
      // If the block is orphaned, use the height from the chaintips cache
      const orphanedBlock = chainTips.getOrphanedBlock(hash);
      if (orphanedBlock) {
        height = orphanedBlock.height;
      } else {
        const block = await bitcoinApi.$getBlock(hash);
        height = block.height;
      }
    }

    let summary: BlockSummary;
    let summaryVersion = 0;
    if (cpfpSummary && !Common.isLiquid()) {
      summary = {
        id: hash,
        transactions: cpfpSummary.transactions.map(tx => {
          let flags: number = 0;
          try {
            flags = Common.getTransactionFlags(tx, height);
          } catch (e) {
            logger.warn('Failed to classify transaction: ' + (e instanceof Error ? e.message : e));
          }
          return {
            txid: tx.txid,
            time: tx.firstSeen,
            fee: tx.fee || 0,
            vsize: tx.vsize,
            value: Math.round(tx.vout.reduce((acc, vout) => acc + (vout.value ? vout.value : 0), 0)),
            rate: tx.effectiveFeePerVsize,
            flags: flags,
          };
        }),
      };
      summaryVersion = cpfpSummary.version;
    } else {
      const txs = (await bitcoinApi.$getTxsForBlock(hash, true)).map(tx => transactionUtils.extendTransaction(tx));
      summary = this.summarizeBlockTransactions(hash, height, txs);
      summaryVersion = 1;
    }

    // Index the response if needed
    if (Common.blocksSummariesIndexingEnabled() === true) {
      await BlocksSummariesRepository.$saveTransactions(height, hash, summary.transactions, summaryVersion);
    }

    return summary.transactions;
  }

  /** @asyncUnsafe */
  public async $getSingleTxFromSummary(hash: string, txid: string): Promise<TransactionClassified | null> {
    const txs = await this.$getStrippedBlockTransactions(hash);
    return txs.find(tx => tx.txid === txid) || null;
  }

  /**
   * Get 15 blocks
   *
   * Internally this function uses two methods to get the blocks, and
   * the method is automatically selected:
   *  - Using previous block hash links
   *  - Using block height
   *
   * @param fromHeight
   * @param limit
   * @returns
   * @asyncUnsafe
   */
  public async $getBlocks(fromHeight?: number, limit: number = 15): Promise<BlockExtended[]> {
    let currentHeight = fromHeight !== undefined ? fromHeight : this.currentBlockHeight;
    if (currentHeight > this.currentBlockHeight) {
      limit -= currentHeight - this.currentBlockHeight;
      currentHeight = this.currentBlockHeight;
    }
    const returnBlocks: BlockExtended[] = [];

    if (currentHeight < 0) {
      return returnBlocks;
    }

    for (let i = 0; i < limit && currentHeight >= 0; i++) {
      let block = this.getBlocks().find((b) => b.height === currentHeight);
      if (block) {
        // Using the memory cache (find by height)
        returnBlocks.push(block);
      } else {
        // Using indexing (find by height, index on the fly, save in database)
        block = await this.$indexBlockByHeight(currentHeight);
        returnBlocks.push(block);
      }
      currentHeight--;
    }

    return returnBlocks;
  }

  /**
   * Used for bulk block data query
   *
   * @param fromHeight
   * @param toHeight
   * @asyncUnsafe
   */
  public async $getBlocksBetweenHeight(fromHeight: number, toHeight: number): Promise<any> {
    if (!Common.indexingEnabled()) {
      return [];
    }

    const blocks: any[] = [];

    while (fromHeight <= toHeight) {
      const block: BlockExtended = await this.$indexBlockByHeight(fromHeight); // early returns the block from database

      // Cleanup fields before sending the response
      const cleanBlock: any = {
        height: block.height ?? null,
        hash: block.id ?? null,
        timestamp: block.timestamp ?? null,
        median_timestamp: block.mediantime ?? null,
        previous_block_hash: block.previousblockhash ?? null,
        difficulty: block.difficulty ?? null,
        header: block.extras.header ?? null,
        version: block.version ?? null,
        bits: block.bits ?? null,
        nonce: block.nonce ?? null,
        size: block.size ?? null,
        weight: block.weight ?? null,
        tx_count: block.tx_count ?? null,
        merkle_root: block.merkle_root ?? null,
        reward: block.extras.reward ?? null,
        total_fee_amt: block.extras.totalFees ?? null,
        avg_fee_amt: block.extras.avgFee ?? null,
        median_fee_amt: block.extras.medianFeeAmt ?? null,
        fee_amt_percentiles: block.extras.feePercentiles ?? null,
        avg_fee_rate: block.extras.avgFeeRate ?? null,
        median_fee_rate: block.extras.medianFee ?? null,
        fee_rate_percentiles: block.extras.feeRange ?? null,
        total_inputs: block.extras.totalInputs ?? null,
        total_input_amt: block.extras.totalInputAmt ?? null,
        total_outputs: block.extras.totalOutputs ?? null,
        total_output_amt: block.extras.totalOutputAmt ?? null,
        segwit_total_txs: block.extras.segwitTotalTxs ?? null,
        segwit_total_size: block.extras.segwitTotalSize ?? null,
        segwit_total_weight: block.extras.segwitTotalWeight ?? null,
        avg_tx_size: block.extras.avgTxSize ?? null,
        utxoset_change: block.extras.utxoSetChange ?? null,
        utxoset_size: block.extras.utxoSetSize ?? null,
        coinbase_raw: block.extras.coinbaseRaw ?? null,
        coinbase_address: block.extras.coinbaseAddress ?? null,
        coinbase_addresses: block.extras.coinbaseAddresses ?? null,
        coinbase_signature: block.extras.coinbaseSignature ?? null,
        coinbase_signature_ascii: block.extras.coinbaseSignatureAscii ?? null,
        pool_slug: block.extras.pool.slug ?? null,
        pool_id: block.extras.pool.id ?? null,
      };

      if (Common.blocksSummariesIndexingEnabled() && cleanBlock.fee_amt_percentiles === null) {
        cleanBlock.fee_amt_percentiles = await BlocksSummariesRepository.$getFeePercentilesByBlockId(cleanBlock.hash);
        if (cleanBlock.fee_amt_percentiles === null) {

          let summary;
          let summaryVersion = 0;
          if (config.MEMPOOL.BACKEND === 'esplora') {
            const txs = (await bitcoinApi.$getTxsForBlock(cleanBlock.hash, cleanBlock.stale)).map(tx => transactionUtils.extendTransaction(tx));
            summary = this.summarizeBlockTransactions(cleanBlock.hash, cleanBlock.height, txs);
            summaryVersion = 1;
          } else {
            // Call Core RPC
            const block = await bitcoinClient.getBlock(cleanBlock.hash, 2);
            summary = this.summarizeBlock(block);
          }

          await BlocksSummariesRepository.$saveTransactions(cleanBlock.height, cleanBlock.hash, summary.transactions, summaryVersion);
          cleanBlock.fee_amt_percentiles = await BlocksSummariesRepository.$getFeePercentilesByBlockId(cleanBlock.hash);
        }
        if (cleanBlock.fee_amt_percentiles !== null) {
          cleanBlock.median_fee_amt = cleanBlock.fee_amt_percentiles[3];
          await blocksRepository.$updateFeeAmounts(cleanBlock.hash, cleanBlock.fee_amt_percentiles, cleanBlock.median_fee_amt);
        }
      }

      cleanBlock.fee_amt_percentiles = {
        'min': cleanBlock.fee_amt_percentiles[0],
        'perc_10': cleanBlock.fee_amt_percentiles[1],
        'perc_25': cleanBlock.fee_amt_percentiles[2],
        'perc_50': cleanBlock.fee_amt_percentiles[3],
        'perc_75': cleanBlock.fee_amt_percentiles[4],
        'perc_90': cleanBlock.fee_amt_percentiles[5],
        'max': cleanBlock.fee_amt_percentiles[6],
      };
      cleanBlock.fee_rate_percentiles = {
        'min': cleanBlock.fee_rate_percentiles[0],
        'perc_10': cleanBlock.fee_rate_percentiles[1],
        'perc_25': cleanBlock.fee_rate_percentiles[2],
        'perc_50': cleanBlock.fee_rate_percentiles[3],
        'perc_75': cleanBlock.fee_rate_percentiles[4],
        'perc_90': cleanBlock.fee_rate_percentiles[5],
        'max': cleanBlock.fee_rate_percentiles[6],
      };

      // Re-org can happen after indexing so we need to always get the
      // latest state from core
      cleanBlock.orphans = chainTips.getOrphanedBlocksAtHeight(cleanBlock.height);

      blocks.push(cleanBlock);
      fromHeight++;
    }

    return blocks;
  }

  public async $getBlockAuditSummary(hash: string): Promise<BlockAudit | null> {
    if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK) && Common.auditIndexingEnabled()) {
      return BlocksAuditsRepository.$getBlockAudit(hash);
    } else {
      return null;
    }
  }

  public async $getBlockTxAuditSummary(hash: string, txid: string): Promise<TransactionAudit | null> {
    if (['mainnet', 'testnet', 'signet', 'testnet4', 'regtest'].includes(config.MEMPOOL.NETWORK) && Common.auditIndexingEnabled()) {
      return BlocksAuditsRepository.$getBlockTxAudit(hash, txid);
    } else {
      return null;
    }
  }

  public getLastDifficultyAdjustmentTime(): number {
    return this.lastDifficultyAdjustmentTime;
  }

  public getPreviousDifficultyRetarget(): number {
    return this.previousDifficultyRetarget;
  }

  public getQuarterEpochBlockTime(): number | null {
    return this.quarterEpochBlockTime;
  }

  public getCurrentBlockHeight(): number {
    return this.currentBlockHeight;
  }

/** @asyncUnsafe */
  public async $indexCPFP(hash: string, height: number, txs?: MempoolTransactionExtended[], stale?: boolean): Promise<CpfpSummary | null> {
    let transactions = txs;
    if (!transactions) {
      if (config.MEMPOOL.BACKEND === 'esplora') {
        transactions = (await bitcoinApi.$getTxsForBlock(hash, true)).map(tx => transactionUtils.extendMempoolTransaction(tx));
      }
      if (!transactions) {
        const block = await bitcoinClient.getBlock(hash, 2);
        transactions = block.tx.map(tx => {
          tx.fee *= 100_000_000;
          return tx;
        });
      }
    }

    if (transactions?.length != null) {
      const { cpfpSummary } = await detectTemplateAlgorithm(height, transactions, [], true);

      if (!stale && Common.cpfpIndexingEnabled() === true) {
        await this.$saveCpfp(hash, height, cpfpSummary);
      }

      const effectiveFeeStats = Common.calcEffectiveFeeStatistics(cpfpSummary.transactions);
      await blocksRepository.$saveEffectiveFeeStats(hash, effectiveFeeStats);

      return cpfpSummary;
    } else {
      logger.err(`Cannot index CPFP for block ${height} - missing transaction data`);
      return null;
    }
  }

  /** @asyncSafe */
  public async $saveCpfp(hash: string, height: number, cpfpSummary: CpfpSummary): Promise<void> {
    try {
      const result = await cpfpRepository.$batchSaveClusters(cpfpSummary.clusters);
      if (!result) {
        await cpfpRepository.$insertProgressMarker(height);
      }
    } catch (e) {
      // not a fatal error, we'll try again next time the indexer runs
    }
  }

  public async $getBlockDefinitionHashes(): Promise<string[] | null> {
    try {
      const [rows]: any = await database.query(`SELECT DISTINCT(definition_hash) FROM blocks WHERE stale = 0`);
      if (rows && Array.isArray(rows)) {
        return rows.map(r => r.definition_hash);
      } else {
        logger.debug(`Unable to retrieve list of blocks.definition_hash from db (no result)`);
        return null;
      }
    } catch (e) {
      logger.debug(`Unable to retrieve list of blocks.definition_hash from db (exception: ${e})`);
      return null;
    }
  }

  public async $getBlocksByDefinitionHash(definitionHash: string): Promise<string[] | null> {
    try {
      const [rows]: any = await database.query(`SELECT hash FROM blocks WHERE definition_hash = ? AND stale = 0`, [definitionHash]);
      if (rows && Array.isArray(rows)) {
        return rows.map(r => r.hash);
      } else {
        logger.debug(`Unable to retrieve list of blocks for definition hash ${definitionHash} from db (no result)`);
        return null;
      }
    } catch (e) {
      logger.debug(`Unable to retrieve list of blocks for definition hash ${definitionHash} from db (exception: ${e})`);
      return null;
    }
  }

  public getOldestCoreLogTimestamp(forceRefresh = false): number | null {
    if (!forceRefresh && this.oldestCoreLogTimestamp !== undefined) {
      return this.oldestCoreLogTimestamp;
    }
    const debugLogPath = config.CORE_RPC.DEBUG_LOG_PATH;
    if (!debugLogPath) {
      this.oldestCoreLogTimestamp = null;
      return null;
    }
    try {
      this.oldestCoreLogTimestamp = getOldestLogTimestampFromLogs(debugLogPath);
      if (this.oldestCoreLogTimestamp !== null) {
        logger.info(`Core debug log entries date back to ${new Date(this.oldestCoreLogTimestamp * 1000).toISOString()}`);
      } else {
        logger.err(`Could not find oldest timestamp in Core debug log file at ${debugLogPath}`);
      }
      return this.oldestCoreLogTimestamp;
    } catch (e) {
      this.oldestCoreLogTimestamp = null;
      logger.err(`Could not read Core debug log file at ${debugLogPath}. Reason: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  }
}

export default new Blocks();
