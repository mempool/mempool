import { isSv2Coinbase } from '../../utils/bitcoin-script';

// Push of block height 975369, as in the example block
const HEIGHT_PUSH = '0309e20e';
// A 47-byte extranonce push whose length byte and contents are all '/', so no test can take its separators from it
const EXTRANONCE_PUSH = '2f' + '2f'.repeat(47);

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

  test('detects Sv2 after the 0x00 delimiter DMND uses (synthetic: no DMND block has signalled Sv2)', () => {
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

  test('takes the separators only from the tag itself', () => {
    const sv2PoolOnly = '09' + Buffer.from('Sv2/pool/', 'utf8').toString('hex');
    // a 47-byte extranonce push starts with 0x2f, which is '/'
    expect(isSv2Coinbase(HEIGHT_PUSH + sv2PoolOnly + '2f' + '00'.repeat(47))).toBe(false);
    // a separate push of '//' after the tag
    expect(isSv2Coinbase(coinbaseWithPushes('Sv2/', '//'))).toBe(false);
    // an extranonce that happens to contain 2f2f
    expect(isSv2Coinbase(HEIGHT_PUSH + '04' + Buffer.from('Sv2/', 'utf8').toString('hex') + '14' + '2f2f' + '00'.repeat(18))).toBe(false);
    // DMND layout: the closing 0x00 ends the tag, and without one there is no tag
    const dmndPoolOnly = Buffer.from('Sv2/DMND/', 'utf8').toString('hex');
    expect(isSv2Coinbase(HEIGHT_PUSH + '00' + dmndPoolOnly + '00' + EXTRANONCE_PUSH)).toBe(false);
    expect(isSv2Coinbase(HEIGHT_PUSH + '00' + dmndPoolOnly + EXTRANONCE_PUSH)).toBe(false);
    // OP_PUSHDATA1 reads only its own length
    expect(isSv2Coinbase(HEIGHT_PUSH + '4c09' + Buffer.from('Sv2/pool/', 'utf8').toString('hex') + EXTRANONCE_PUSH)).toBe(false);
  });

  test('rejects a push longer than the coinbase', () => {
    expect(isSv2Coinbase(HEIGHT_PUSH + '20' + Buffer.from('Sv2/a/b/', 'utf8').toString('hex'))).toBe(false);
  });

  test('reads the tag after a height push of any length', () => {
    // height 300 is a 2-byte push
    expect(isSv2Coinbase('022c01' + coinbaseWithPushes('Sv2/pool/miner/').slice(HEIGHT_PUSH.length))).toBe(true);
    // heights 1 to 16 are a single OP_1 to OP_16 opcode with no data bytes
    expect(isSv2Coinbase('5b' + coinbaseWithPushes('Sv2/pool/miner/').slice(HEIGHT_PUSH.length))).toBe(true);
  });

  test('reads a tag pushed with OP_PUSHDATA1', () => {
    // 81 bytes, over the 75 a direct push can hold; the scriptSig stays within the 100-byte coinbase limit
    const tag = Buffer.from('Sv2/' + 'p'.repeat(70) + '/miner/', 'utf8');
    expect(isSv2Coinbase(HEIGHT_PUSH + '4c' + tag.length.toString(16).padStart(2, '0') + tag.toString('hex'))).toBe(true);
  });

  test('rejects malformed hex', () => {
    const valid = coinbaseWithPushes('Sv2/pool/miner/');
    expect(isSv2Coinbase(valid + '0')).toBe(false);
    expect(isSv2Coinbase('zz' + valid.slice(2))).toBe(false);
    expect(isSv2Coinbase(valid + 'zz')).toBe(false);
  });

  test('handles empty and short coinbases', () => {
    expect(isSv2Coinbase('')).toBe(false);
    expect(isSv2Coinbase(null as unknown as string)).toBe(false);
    expect(isSv2Coinbase(HEIGHT_PUSH)).toBe(false);
  });
});
