import { isSv2Coinbase } from '../../utils/bitcoin-script';

// Push of block height 975369, as in the example block
const HEIGHT_PUSH = '0309e20e';
const EXTRANONCE_PUSH = '14' + '00'.repeat(20);

/** A coinbase scriptSig with the height, then a push of each given string, then an extranonce */
function coinbaseWithPushes(...pushes: string[]): string {
  const tags = pushes.map((push) => {
    const data = Buffer.from(push, 'utf8');
    return data.length.toString(16).padStart(2, '0') + data.toString('hex');
  });
  return HEIGHT_PUSH + tags.join('') + EXTRANONCE_PUSH;
}

describe('isSv2Coinbase', () => {
  test('detects Sv2/pool_tag/miner_tag/', () => {
    expect(isSv2Coinbase(coinbaseWithPushes('Sv2/pool/miner/'))).toBe(true);
  });

  test('detects Sv2 with empty pool and miner tags', () => {
    expect(isSv2Coinbase(coinbaseWithPushes('Sv2///'))).toBe(true);
  });

  test('detects the example block 975369 (Sv2/MARA🇺🇸🇺🇸//)', () => {
    const coinbaseRaw = '0309e20e1a5376322f4d415241f09f87baf09f87b8f09f87baf09f87b82f2f1401000000000000000000000000001014b8050000';
    expect(isSv2Coinbase(coinbaseRaw)).toBe(true);
  });

  test('detects Sv2 after the 0x00 delimiter DMND uses', () => {
    const tag = Buffer.from('Sv2/DMND/GM/', 'utf8').toString('hex');
    expect(isSv2Coinbase(HEIGHT_PUSH + '00' + tag + '00' + EXTRANONCE_PUSH)).toBe(true);
  });

  test('ignores pool and miner tags without the Sv2 prefix', () => {
    expect(isSv2Coinbase(coinbaseWithPushes('/pool/miner/'))).toBe(false);
    // DMND block 955318: /DMND/GM/ after the 0x00 delimiter
    expect(isSv2Coinbase('03b6930e002f444d4e442f474d2f00415fbf8800000000000000000008b744447844440000000005351000000000')).toBe(false);
  });

  test('only matches Sv2 with that exact case', () => {
    expect(isSv2Coinbase(coinbaseWithPushes('sv2/pool/miner/'))).toBe(false);
    expect(isSv2Coinbase(coinbaseWithPushes('SV2/pool/miner/'))).toBe(false);
  });

  test('ignores Sv2 anywhere but the start of the tag after the height', () => {
    expect(isSv2Coinbase(coinbaseWithPushes('/pool/Sv2/'))).toBe(false);
    expect(isSv2Coinbase(coinbaseWithPushes('Mined by Sv2/pool/miner/'))).toBe(false);
    expect(isSv2Coinbase(coinbaseWithPushes('/pool/miner/', 'Sv2///'))).toBe(false);
  });

  test('needs the pool and miner tag separators', () => {
    expect(isSv2Coinbase(coinbaseWithPushes('Sv2/'))).toBe(false);
    expect(isSv2Coinbase(coinbaseWithPushes('Sv2/pool/'))).toBe(false);
  });

  test('handles empty and short coinbases', () => {
    expect(isSv2Coinbase('')).toBe(false);
    expect(isSv2Coinbase(null as unknown as string)).toBe(false);
    expect(isSv2Coinbase(HEIGHT_PUSH)).toBe(false);
  });
});
