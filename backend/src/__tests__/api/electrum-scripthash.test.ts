const mockElectrumClient = {
  initElectrum: jest.fn(() => Promise.resolve()),
  blockchainScripthash_getBalance: jest.fn(),
  blockchainScripthash_getHistory: jest.fn(),
  blockchainScripthash_listunspent: jest.fn(),
};

const mockCache = new Map<string, any>();

jest.mock('@mempool/electrum-client', () => jest.fn(() => mockElectrumClient));
jest.mock('../../api/memory-cache', () => ({
  __esModule: true,
  default: {
    get: jest.fn((type: string, id: string) => mockCache.get(`${type}:${id}`) ?? null),
    set: jest.fn((type: string, id: string, data: any) => { mockCache.set(`${type}:${id}`, data); }),
  },
}));
jest.mock('../../api/bitcoin/bitcoin-api', () => ({
  __esModule: true,
  default: class MockBitcoinApi {
    protected bitcoindClient: any;
    constructor(bitcoinClient: any) {
      this.bitcoindClient = bitcoinClient;
    }
    async $getRawTransaction(_txId: string, _addPrevout = false, _lazyPrevouts = false): Promise<any> {
      return {};
    }
  },
}));

import { createHash } from 'crypto';
import BitcoindElectrsApi from '../../api/bitcoin/electrum-api';
import loadingIndicators from '../../api/loading-indicators';

describe('BitcoindElectrsApi scripthash byte order', () => {
  const bigEndianHash = '00112233445566778899aabbccddeeff0123456789abcdef0011223344556677';
  const littleEndianHash = '7766554433221100efcdab8967452301ffeeddccbbaa99887766554433221100';

  let api: BitcoindElectrsApi;
  let bitcoindClient: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCache.clear();
    bitcoindClient = {
      validateAddress: jest.fn(),
    };
    api = new BitcoindElectrsApi(bitcoindClient);
  });

  test('$getScriptHash queries Electrum in little-endian and returns big-endian scripthash', async () => {
    mockElectrumClient.blockchainScripthash_getBalance.mockResolvedValue({
      confirmed: 50000,
      unconfirmed: 0,
    });
    mockElectrumClient.blockchainScripthash_getHistory.mockResolvedValue([
      { tx_hash: 'aa'.repeat(32), height: 900000 },
    ]);

    const result = await api.$getScriptHash(bigEndianHash);

    expect(mockElectrumClient.blockchainScripthash_getBalance).toHaveBeenCalledWith(littleEndianHash);
    expect(mockElectrumClient.blockchainScripthash_getHistory).toHaveBeenCalledWith(littleEndianHash);
    expect(result.scripthash).toBe(bigEndianHash);
    expect(result.electrum).toBe(true);
    expect(result.chain_stats.tx_count).toBe(1);
    expect(result.chain_stats.funded_txo_sum).toBe(50000);
  });

  test('$getScriptHashTransactions queries Electrum in little-endian and tracks progress with big-endian key', async () => {
    const progressSpy = jest.spyOn(loadingIndicators, 'setProgress').mockImplementation(() => undefined);
    const txid = 'bb'.repeat(32);
    mockElectrumClient.blockchainScripthash_getHistory.mockResolvedValue([
      { tx_hash: txid, height: 900000 },
    ]);
    const getRawTxSpy = jest.spyOn(api, '$getRawTransaction').mockResolvedValue({ txid } as any);

    const txs = await api.$getScriptHashTransactions(bigEndianHash);

    expect(mockElectrumClient.blockchainScripthash_getHistory).toHaveBeenCalledWith(littleEndianHash);
    expect(getRawTxSpy).toHaveBeenCalledWith(txid, false, true);
    expect(progressSpy).toHaveBeenCalledWith('address-' + bigEndianHash, 0);
    expect(progressSpy).toHaveBeenCalledWith('address-' + bigEndianHash, 100);
    expect(txs).toHaveLength(1);

    progressSpy.mockRestore();
  });

  test('$getScriptHashUtxos and $getAddressUtxos query Electrum in little-endian', async () => {
    mockElectrumClient.blockchainScripthash_listunspent.mockResolvedValue([]);

    await api.$getScriptHashUtxos(bigEndianHash);
    expect(mockElectrumClient.blockchainScripthash_listunspent).toHaveBeenCalledWith(littleEndianHash);

    mockElectrumClient.blockchainScripthash_listunspent.mockClear();
    const scriptPubKey = '0014751e76e8199196d454941c45d1b3a323f1433bd6';
    const expectedElectrumHash = createHash('sha256')
      .update(Buffer.from(scriptPubKey, 'hex'))
      .digest()
      .reverse()
      .toString('hex');
    bitcoindClient.validateAddress.mockResolvedValue({ isvalid: true, scriptPubKey });

    await api.$getAddressUtxos('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4');
    expect(mockElectrumClient.blockchainScripthash_listunspent).toHaveBeenCalledWith(expectedElectrumHash);
  });
});
