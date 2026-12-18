import * as WebSocket from 'ws';

jest.useFakeTimers();

jest.mock('../../api/mempool-blocks', () => ({
  __esModule: true,
  default: {
    $updateBlockTemplates: jest.fn(async () => undefined),
    $rustUpdateBlockTemplates: jest.fn(async () => undefined),
    processClusterMempoolBlocks: jest.fn(),
    getMempoolBlocks: jest.fn(() => []),
    getMempoolBlockDeltas: jest.fn(() => []),
    getMempoolBlocksWithTransactions: jest.fn(() => []),
    setBlocks: jest.fn(),
  },
}));

jest.mock('../../api/mempool', () => ({
  __esModule: true,
  default: {
    getMempoolInfo: jest.fn(() => ({})),
    getVBytesPerSecond: jest.fn(() => 0),
    getLatestTransactions: jest.fn(() => []),
    getMempool: jest.fn(() => ({})),
    getAccelerations: jest.fn(() => ({})),
    isInSync: jest.fn(() => false),
    getAccelerationPositions: jest.fn(() => []),
    hasPriority: jest.fn(() => false),
    handleRbfTransactions: jest.fn(),
    removeFromSpendMap: jest.fn(),
    addToSpendMap: jest.fn(),
  },
}));

jest.mock('../../api/fee-api', () => ({
  __esModule: true,
  default: {
    getPreciseRecommendedFee: jest.fn(() => ({})),
  },
}));

jest.mock('../../api/difficulty-adjustment', () => ({
  __esModule: true,
  default: {
    getDifficultyAdjustment: jest.fn(() => ({})),
  },
}));

jest.mock('../../api/blocks', () => ({
  __esModule: true,
  default: {
    getBlocks: jest.fn(() => []),
    getCurrentBlockHeight: jest.fn(() => 978000),
  },
}));

jest.mock('../../api/rbf-cache', () => ({
  __esModule: true,
  default: {
    getRbfChanges: jest.fn(() => ({ trees: {}, map: {} })),
    getRbfTrees: jest.fn(() => []),
    getLatestRbfSummary: jest.fn(() => []),
    getRbfSummaries: jest.fn(() => []),
    evict: jest.fn(),
  },
}));

jest.mock('../../api/services/acceleration', () => ({
  __esModule: true,
  default: {
    getAccelerations: jest.fn(() => ({})),
    getAccelerationDelta: jest.fn(() => []),
  },
}));

jest.mock('../../api/services/wallets', () => ({
  __esModule: true,
  default: {
    processMempool: jest.fn(() => []),
    processBlock: jest.fn(() => []),
    getWallets: jest.fn(() => []),
  },
}));

const websocketHandler = require('../../api/websocket-handler').default;

describe('WebsocketHandler track-scriptpubkeys', () => {
  test('indexes transactions by raw scriptpubkey in makeAddressCache without hashing', () => {
    const scriptA = '51024e73';
    const scriptB = '76a914' + '11'.repeat(20) + '88ac';

    const fundingTx = {
      txid: 'funding-tx',
      vin: [],
      vout: [{ scriptpubkey: scriptA, value: 1000 }],
    };
    const spendingTx = {
      txid: 'spending-tx',
      vin: [{ prevout: { scriptpubkey: scriptA, value: 1000 } }],
      vout: [{ scriptpubkey: scriptB, value: 900 }],
    };

    const cache = websocketHandler.makeAddressCache([fundingTx, spendingTx]);
    expect(Array.from(cache[scriptA])).toEqual([fundingTx, spendingTx]);
    expect(Array.from(cache[scriptB])).toEqual([spendingTx]);
  });

  test('delivers removed-only mempool updates and confirmed block status for tracked scriptpubkeys', async () => {
    const scriptA = '51024e73';
    const sent: any[] = [];
    const mockClient: any = {
      readyState: WebSocket.OPEN,
      bufferedAmount: 0,
      'track-scriptpubkeys': [scriptA],
      send: jest.fn((payload: string) => sent.push(JSON.parse(payload))),
    };
    const origServers = websocketHandler.webSocketServers;
    websocketHandler.webSocketServers = [{ clients: new Set([mockClient]) }];

    try {
      const removedTx: any = {
        txid: 'removed-tx',
        vin: [],
        vout: [{ scriptpubkey: scriptA, value: 1000 }],
        status: { confirmed: false },
      };

      await websocketHandler.$handleMempoolChange(
        {},
        0,
        [],
        [[removedTx]],
        [],
      );

      expect(sent).toHaveLength(1);
      expect(sent[0]['multi-scriptpubkey-transactions'][scriptA]).toEqual({
        mempool: [],
        confirmed: [],
        removed: [removedTx],
      });

      const confirmedTx: any = {
        txid: 'confirmed-tx',
        vin: [],
        vout: [{ scriptpubkey: scriptA, value: 1000 }],
        status: { confirmed: false },
      };
      const block: any = {
        id: '0000000000000000000000000000000000000000000000000000000000000001',
        height: 978000,
        timestamp: 1796000000,
        extras: {},
      };
      await websocketHandler.handleNewBlock(block, [confirmedTx.txid], [confirmedTx], {});

      expect(sent).toHaveLength(2);
      expect(sent[1]['multi-scriptpubkey-transactions'][scriptA].confirmed).toHaveLength(1);
      expect(sent[1]['multi-scriptpubkey-transactions'][scriptA].confirmed[0].status).toEqual({
        confirmed: true,
        block_height: 978000,
        block_hash: block.id,
        block_time: 1796000000,
      });
    } finally {
      websocketHandler.webSocketServers = origServers;
    }
  });
});
