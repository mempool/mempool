const mockAxiosGet = jest.fn();

jest.mock('../../config', () => ({
  __esModule: true,
  default: {
    MEMPOOL: { OFFICIAL: false, NETWORK: 'mainnet' },
    MEMPOOL_SERVICES: { ACCELERATIONS: false, API: '' },
    EXTERNAL_DATA_SERVER: { MEMPOOL_API: 'https://mempool.space/api/v1' },
  },
}));
jest.mock('../../logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), err: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../api/mempool', () => ({
  __esModule: true,
  default: { getMempool: () => ({}) },
}));
jest.mock('../../api/websocket-handler', () => ({
  __esModule: true,
  default: { handleAccelerationsChanged: jest.fn() },
}));
jest.mock('../../api/common', () => ({
  Common: { sleep$: jest.fn().mockResolvedValue(undefined) },
}));
jest.mock('axios', () => ({
  __esModule: true,
  default: { get: (...args: any[]) => mockAxiosGet(...args) },
}));

import accelerationApi, { Acceleration } from '../../api/services/acceleration';

function fakeTxid(n: number): string {
  return n.toString(16).padStart(64, '0');
}

function makeAcceleration(txid: string, feeDelta = 5000): Acceleration {
  return {
    txid,
    added: 1_700_000_000,
    effectiveVsize: 200,
    effectiveFee: 10000,
    feeDelta,
    pools: [1],
  };
}

describe('AccelerationApi on-demand polling', () => {
  let now = 1_700_000_000_000;

  beforeEach(() => {
    now = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    (accelerationApi as any).myAccelerations.clear();
    (accelerationApi as any)._accelerations = {};
    (accelerationApi as any).lastPoll = 0;
    (accelerationApi as any).forcePoll = false;
    (accelerationApi as any).refreshRequestedUntil = 0;
    mockAxiosGet.mockReset();
    mockAxiosGet.mockResolvedValue({ data: [] });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('tracks on-demand acceleration lifecycle and refreshes on repeat requests', async () => {
    const txid = fakeTxid(77);
    accelerationApi.accelerationRequested(txid);
    mockAxiosGet.mockResolvedValueOnce({ data: [makeAcceleration(txid, 5000)] });
    await accelerationApi.$updateAccelerations();
    expect(accelerationApi.getAccelerations()[txid]?.feeDelta).toBe(5000);

    now += 2000;
    accelerationApi.accelerationRequested(txid);
    await accelerationApi.$updateAccelerations();
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);

    now += 9000;
    mockAxiosGet.mockRejectedValueOnce(new Error('network'));
    await accelerationApi.$updateAccelerations();
    expect(mockAxiosGet).toHaveBeenCalledTimes(2);

    now += 11000;
    mockAxiosGet.mockResolvedValueOnce({ data: [makeAcceleration(txid, 12000)] });
    await accelerationApi.$updateAccelerations();
    expect(mockAxiosGet).toHaveBeenCalledTimes(3);
    expect(accelerationApi.getAccelerations()[txid]?.feeDelta).toBe(12000);

    now += 2000;
    accelerationApi.accelerationConfirmed();
    mockAxiosGet.mockResolvedValueOnce({ data: [] });
    await accelerationApi.$updateAccelerations();
    expect(mockAxiosGet).toHaveBeenCalledTimes(4);
    expect(accelerationApi.countMyAccelerationsWithStatus('done')).toBe(1);
  });

  test('preserves active accelerations when the request queue reaches capacity', async () => {
    const activeTxid = fakeTxid(1);
    accelerationApi.accelerationRequested(activeTxid);
    mockAxiosGet.mockResolvedValueOnce({ data: [makeAcceleration(activeTxid)] });
    await accelerationApi.$updateAccelerations();

    for (let i = 2; i <= 1050; i++) {
      accelerationApi.accelerationRequested(fakeTxid(i));
    }

    expect((accelerationApi as any).myAccelerations.size).toBe(1000);
    expect(accelerationApi.countMyAccelerationsWithStatus('accelerating')).toBe(1);
  });
});
