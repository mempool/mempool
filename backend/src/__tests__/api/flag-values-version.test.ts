import { TransactionFlags } from '../../mempool.interfaces';

jest.useFakeTimers();

const mockFlagValues = new Map<string, { version: number; flags: Record<string, { txCount: number; vSizeTotal: number }> }>();
const mockSummaries = new Map<number, { version: number; flags: bigint; timestamp: number }>();

const $getTipAndTailIndexedByBucketSize = jest.fn(async () => null);
const $deleteFlagValuesBelowHeight = jest.fn(async () => undefined);
const $deleteFlagValuesFromHeight = jest.fn(async () => undefined);
const $getIndexedStartHeights = jest.fn(async (bucketSize: number, startHeight: number, latestHeight: number) => {
  const result = new Map<number, number>();
  for (const [key, entry] of mockFlagValues.entries()) {
    const [bs, sh] = key.split(':').map(Number);
    if (bs === bucketSize && sh <= startHeight && sh >= latestHeight) {
      result.set(sh, entry.version);
    }
  }
  return result;
});
const $saveBatchFlagValues = jest.fn(async (bucketSize: number, startHeight: number, dataPerFlag: any, _avgTs: number, version = 1) => {
  mockFlagValues.set(`${bucketSize}:${startHeight}`, { version, flags: dataPerFlag });
});
const $updateFlagValues = jest.fn(async (bucketSize: number, startHeight: number, dataPerFlag: any, _avgTs: number, version = 1) => {
  mockFlagValues.set(`${bucketSize}:${startHeight}`, { version, flags: dataPerFlag });
});

jest.mock('../../repositories/FlagValueRepository', () => ({
  __esModule: true,
  INDEXING_PRESETS: [{ name: 'per block', bucketSize: 1, retentionSpan: 144 }],
  TARGET_FLAG_VALUES_VERSION: 1,
  default: {
    $getTipAndTailIndexedByBucketSize: () => $getTipAndTailIndexedByBucketSize(),
    $deleteFlagValuesBelowHeight: () => $deleteFlagValuesBelowHeight(),
    $deleteFlagValuesFromHeight: () => $deleteFlagValuesFromHeight(),
    $getIndexedStartHeights: (bucketSize: number, startHeight: number, latestHeight: number) => $getIndexedStartHeights(bucketSize, startHeight, latestHeight),
    $saveBatchFlagValues: (bucketSize: number, startHeight: number, dataPerFlag: any, avgTs: number, version?: number) => $saveBatchFlagValues(bucketSize, startHeight, dataPerFlag, avgTs, version),
    $updateFlagValues: (bucketSize: number, startHeight: number, dataPerFlag: any, avgTs: number, version?: number) => $updateFlagValues(bucketSize, startHeight, dataPerFlag, avgTs, version),
  },
}));

const $getTipIndexed = jest.fn(async () => 10);
const $getSummariesBetweenHeights = jest.fn(async (startHeight: number, latestHeight: number) => {
  const rows: { height: number; transactions: string; timestamp: number }[] = [];
  for (let h = startHeight; h > latestHeight; h--) {
    const s = mockSummaries.get(h);
    if (s && s.version >= 1) {
      rows.push({
        height: h,
        timestamp: s.timestamp,
        transactions: JSON.stringify([{ txid: `tx-${h}`, vsize: 200, flags: Number(s.flags) }]),
      });
    }
  }
  return rows;
});

jest.mock('../../repositories/BlocksSummariesRepository', () => ({
  __esModule: true,
  default: {
    $getTipIndexed: () => $getTipIndexed(),
    $getSummariesBetweenHeights: (startHeight: number, latestHeight: number) => $getSummariesBetweenHeights(startHeight, latestHeight),
  },
}));

jest.mock('../../api/common', () => ({
  Common: {
    blocksSummariesIndexingEnabled: jest.fn(() => true),
    isLiquid: jest.fn(() => false),
    sleep$: jest.fn(async () => undefined),
  },
}));

const blocks = require('../../api/blocks').default;

describe('flag_values versioned rebuild', () => {
  beforeEach(() => {
    mockFlagValues.clear();
    mockSummaries.clear();
    jest.clearAllMocks();
    blocks.indexingFlagValues = false;
  });

  test('rebuilds version-0 buckets after summaries are reclassified even across restarts', async () => {
    // Seed heights 0..10: heights 0..8 are already version 1; heights 9..10 were reset to version 0 by migration 115.
    for (let h = 0; h <= 10; h++) {
      const oldFlags = h <= 8 ? 0n : 0n;
      mockFlagValues.set(`1:${h}`, { version: h >= 9 ? 0 : 1, flags: { '0': { txCount: 1, vSizeTotal: 200 } } });
      mockSummaries.set(h, { version: h >= 9 ? 0 : 2, flags: oldFlags, timestamp: 1700000000 + h * 600 });
    }
    // Tip of classified summaries is 8 while 9..10 are still version 0, or 10 once tip is classified.
    // Simulate block 10 reclassified with post_quantum flag while block 9 is still version 0.
    mockSummaries.set(10, { version: 2, flags: TransactionFlags.post_quantum, timestamp: 1700006000 });

    await blocks.$generateFlagValuesDatabase();

    // Block 10 was rebuilt atomically to version 1 with post_quantum flag; block 9 stays intact at version 0.
    expect($updateFlagValues).toHaveBeenCalledTimes(1);
    expect($updateFlagValues).toHaveBeenCalledWith(
      1,
      10,
      { [TransactionFlags.post_quantum.toString()]: { txCount: 1, vSizeTotal: 200 } },
      1700006000,
      1,
    );
    expect(mockFlagValues.get('1:10')?.version).toBe(1);
    expect(mockFlagValues.get('1:9')?.version).toBe(0);
    expect(mockFlagValues.get('1:9')?.flags).toEqual({ '0': { txCount: 1, vSizeTotal: 200 } });

    // Simulate classification finishing block 9, followed by a restart (empty in-memory flagValuesDeleteQueue).
    mockSummaries.set(9, { version: 2, flags: TransactionFlags.post_quantum, timestamp: 1700005400 });
    blocks.flagValuesDeleteQueue = [];
    jest.clearAllMocks();

    await blocks.$generateFlagValuesDatabase();

    // Version-0 bucket 9 is rebuilt on the next run despite empty in-memory queue.
    expect($updateFlagValues).toHaveBeenCalledTimes(1);
    expect($updateFlagValues).toHaveBeenCalledWith(
      1,
      9,
      { [TransactionFlags.post_quantum.toString()]: { txCount: 1, vSizeTotal: 200 } },
      1700005400,
      1,
    );
    expect(mockFlagValues.get('1:9')?.version).toBe(1);

    // Subsequent run skips all version-1 buckets.
    jest.clearAllMocks();
    await blocks.$generateFlagValuesDatabase();
    expect($updateFlagValues).not.toHaveBeenCalled();
    expect($saveBatchFlagValues).not.toHaveBeenCalled();
  });
});
