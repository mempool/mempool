jest.mock('../../api/bitcoin/bitcoin-api-factory', () => ({
  __esModule: true,
  default: { $getTxIdsForBlock: jest.fn().mockResolvedValue(['00'.repeat(32)]) },
}));
jest.mock('../../api/websocket-handler', () => ({}));
jest.mock('../../api/fee-api', () => ({}));
jest.mock('../../api/mempool-blocks', () => ({}));
jest.mock('../../api/backend-info', () => ({}));
jest.mock('../../api/transaction-utils', () => ({}));
jest.mock('../../api/blocks', () => ({}));
jest.mock('../../api/bitcoin/bitcoin-client', () => ({}));
jest.mock('../../api/difficulty-adjustment', () => ({}));
jest.mock('../../repositories/TransactionRepository', () => ({}));
jest.mock('../../api/cpfp', () => ({}));
jest.mock('../../tasks/pools-updater', () => ({}));
jest.mock('../../api/chain-tips', () => ({}));
jest.mock('../../repositories/FlagValueRepository', () => ({ INTERVAL_PRESETS: {} }));

import bitcoinRoutes from '../../api/bitcoin/bitcoin.routes';
import loadingIndicators from '../../api/loading-indicators';

describe('BitcoinRoutes block transactions loading indicator', () => {
  test('clears the indicator when the start index is past the last transaction', async () => {
    const hash = 'ab'.repeat(32);
    const res = { json: jest.fn() };
    await (bitcoinRoutes as any).getBlockTransactions({ params: { hash, index: '10' } }, res);
    expect(res.json).toHaveBeenCalledWith([]);
    expect(loadingIndicators.getLoadingIndicators()).not.toHaveProperty('blocktxs-' + hash);
  });
});
