jest.mock('@mempool/electrum-client', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    initElectrum: jest.fn().mockResolvedValue(undefined),
    blockchainScripthash_getHistory: jest.fn().mockResolvedValue([]),
  })),
}));
jest.mock('../../api/memory-cache', () => ({
  __esModule: true,
  default: { get: jest.fn(), set: jest.fn() },
}));
jest.mock('../../api/blocks', () => ({}));
jest.mock('../../api/transaction-utils', () => ({}));
jest.mock('../../indexer', () => ({}));

import BitcoindElectrsApi from '../../api/bitcoin/electrum-api';
import loadingIndicators from '../../api/loading-indicators';

describe('BitcoindElectrsApi loading indicators', () => {
  const bitcoindClient = {
    validateAddress: jest.fn().mockResolvedValue({ isvalid: true, scriptPubKey: '0014' + '00'.repeat(20) }),
  };
  const api = new BitcoindElectrsApi(bitcoindClient);

  test('clears the indicator for an address with no history', async () => {
    await api.$getAddressTransactions('bc1qempty', '');
    expect(loadingIndicators.getLoadingIndicators()).not.toHaveProperty('address-bc1qempty');
  });

  test('clears the indicator for a scripthash with no history', async () => {
    await api.$getScriptHashTransactions('deadbeef');
    expect(loadingIndicators.getLoadingIndicators()).not.toHaveProperty('address-deadbeef');
  });
});
