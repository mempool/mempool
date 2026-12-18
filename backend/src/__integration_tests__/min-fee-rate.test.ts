import DB from '../database';
import BlocksRepository from '../repositories/BlocksRepository';
import { MIN_FEE_RATE_VERSION } from '../api/mining/min-fee-rate';
import {
  setupTestDatabase,
  waitForDatabase,
  cleanupTestData,
  insertTestPool,
  insertTestBlock,
} from './test-helpers';

const DAY = 86400;
const STEP = DAY / 10;
// Median time past trails a block by about six blocks.
const MTP_LAG = 6 * STEP;
const D0 = Date.UTC(2026, 0, 1) / 1000;
const FIRST_HEIGHT = 900000;

interface TestBlock {
  height: number;
  timestamp: number;
  mtp?: number;
  rate?: number | null;
  computed?: boolean;
}

describe('Minimum daily fee rate', () => {
  let poolId: number;

  beforeAll(async () => {
    await waitForDatabase();
    await setupTestDatabase();
  }, 120000);

  beforeEach(async () => {
    await cleanupTestData();
    poolId = await insertTestPool({ name: 'Unknown', slug: 'unknown' });
  });

  afterAll(async () => {
    await cleanupTestData();
  });

  // Ten blocks a day from D0 for `dayCount` days; each day's rate is 1 + its index.
  function chain(dayCount: number): TestBlock[] {
    const blocks: TestBlock[] = [];
    for (let i = 0; i < dayCount * 10; i++) {
      const day = Math.floor(i / 10);
      blocks.push({
        height: FIRST_HEIGHT + i,
        timestamp: D0 + i * STEP + 600,
        rate: day + 1 + (i % 10) / 10,
      });
    }
    return blocks;
  }

  const at = (blocks: TestBlock[], day: number, index: number): TestBlock =>
    blocks[day * 10 + index];

  async function insert(blocks: TestBlock[]): Promise<void> {
    for (const block of blocks) {
      await insertTestBlock({
        height: block.height,
        hash: block.height.toString(16).padStart(64, '0'),
        blockTimestamp: new Date(block.timestamp * 1000),
        poolId,
      });
      await DB.query(
        'UPDATE blocks SET median_timestamp = FROM_UNIXTIME(?), min_fee_rate = ?, min_fee_rate_version = ? WHERE height = ?',
        [
          block.mtp ?? block.timestamp - MTP_LAG,
          block.rate ?? null,
          block.computed === false ? 0 : MIN_FEE_RATE_VERSION,
          block.height,
        ]
      );
    }
  }

  // Returns the published days and checks that the coverage counts exactly those.
  async function published(): Promise<
    { day: number; minRate: number; minHeight: number }[]
  > {
    const rows = await BlocksRepository.$getMinFeeRatesByDay(null);
    const coverage = await BlocksRepository.$getMinFeeRateCoverage();
    expect(coverage.count).toBe(rows.length);
    expect(coverage.firstDay).toBe(rows.length ? rows[0].timestamp : null);
    return rows.map((row) => ({
      day: (row.timestamp - D0) / DAY,
      minRate: row.minRate,
      minHeight: row.minHeight,
    }));
  }

  const days = async (): Promise<number[]> =>
    (await published()).map((row) => row.day);

  test('publishes complete days once median time past has passed them', async () => {
    const blocks = chain(7);
    await insert(blocks);

    expect(await published()).toEqual(
      [1, 2, 3, 4, 5].map((day) => ({
        day,
        minRate: day + 1,
        minHeight: at(blocks, day, 0).height,
      }))
    );
  });

  test('withholds the last day until median time past passes midnight', async () => {
    const blocks = chain(7);
    // The tip is past midnight, but its median time past is still on day 5.
    await insert(blocks.slice(0, 6 * 10 + 3));
    expect(await days()).toEqual([1, 2, 3, 4]);

    await insert(blocks.slice(6 * 10 + 3));
    expect(await days()).toEqual([1, 2, 3, 4, 5]);
  });

  test('withholds a day whose missing block comes after a later-dated one', async () => {
    const blocks = chain(7);
    // Day 2 ends with a block dated day 3, then a missing block dated day 2 again.
    at(blocks, 2, 9).timestamp = D0 + 3 * DAY + 60;
    const missing = at(blocks, 3, 0);
    missing.timestamp = D0 + 3 * DAY - 60;
    await insert(blocks.filter((block) => block !== missing));

    expect(await days()).toEqual([1, 4, 5]);
  });

  test('withholds a day whose missing block lies just before its first one', async () => {
    const blocks = chain(7);
    const missing = at(blocks, 2, 9);
    await insert(blocks.filter((block) => block !== missing));

    expect(await days()).toEqual([1, 4, 5]);
  });

  test('keeps publishing days a missing block cannot reach', async () => {
    const blocks = chain(7);
    // Early on day 2 it could still carry day 1's date, but not day 3's.
    const missing = at(blocks, 2, 1);
    await insert(blocks.filter((block) => block !== missing));

    expect(await days()).toEqual([3, 4, 5]);
  });

  test('withholds uncomputed days and skips days without a rate', async () => {
    const blocks = chain(7);
    at(blocks, 2, 4).computed = false;
    for (let i = 0; i < 10; i++) {
      at(blocks, 3, i).rate = null;
    }
    at(blocks, 4, 0).rate = null;
    await insert(blocks);

    expect(await published()).toEqual([
      { day: 1, minRate: 2, minHeight: at(blocks, 1, 0).height },
      { day: 4, minRate: 5.1, minHeight: at(blocks, 4, 1).height },
      { day: 5, minRate: 6, minHeight: at(blocks, 5, 0).height },
    ]);
  });
});
