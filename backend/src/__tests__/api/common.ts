import { Common } from '../../api/common';
import { MempoolTransactionExtended, TransactionExtended, TransactionFlags } from '../../mempool.interfaces';

const randomTransactions = require('./test-data/transactions-random.json');
const replacedTransactions = require('./test-data/transactions-replaced.json');
const rbfTransactions = require('./test-data/transactions-rbfs.json');
const nonStandardTransactions = require('./test-data/non-standard-txs.json');
const postQuantumTransactions = require('./test-data/transactions-post-quantum.json');

describe('Common', () => {
  describe('RBF', () => {
    const newTransactions = rbfTransactions.concat(randomTransactions);
    test('should detect RBF transactions with fast method', () => {
      const result: { [txid: string]: { replaced: MempoolTransactionExtended[], replacedBy: TransactionExtended }} = Common.findRbfTransactions(newTransactions, replacedTransactions);
      expect(Object.values(result).length).toEqual(2);
      expect(result).toHaveProperty('7219d95161f3718335991ac6d967d24eedec370908c9879bb1e192e6d797d0a6');
      expect(result).toHaveProperty('5387881d695d4564d397026dc5f740f816f8390b4b2c5ec8c20309122712a875');
    });

    test('should detect RBF transactions with scalable method', () => {
      const result: { [txid: string]: { replaced: MempoolTransactionExtended[], replacedBy: TransactionExtended }} = Common.findRbfTransactions(newTransactions, replacedTransactions, true);
      expect(Object.values(result).length).toEqual(2);
      expect(result).toHaveProperty('7219d95161f3718335991ac6d967d24eedec370908c9879bb1e192e6d797d0a6');
      expect(result).toHaveProperty('5387881d695d4564d397026dc5f740f816f8390b4b2c5ec8c20309122712a875');
    });
  });

  describe('Mempool Goggles', () => {
    test('should detect nonstandard transactions', () => {
      nonStandardTransactions.forEach((tx) => {
        expect(Common.isNonStandard(tx)).toEqual(true);
      });
    });

    test('should not misclassify as nonstandard transactions', () => {
      randomTransactions.forEach((tx) => {
        expect(Common.isNonStandard(tx)).toEqual(false);
      });
    });

    test('should flag the PQB and QSB funding and spending transactions', () => {
      postQuantumTransactions.forEach((tx) => {
        expect(BigInt(Common.getTransactionFlags(tx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);
      });
    });

    test('should reject QSB prefix with trivial or truncated body', () => {
      const qsbPrefix = '383035022100cd5d30548bce1250c3c711be4b9a92d2716a8942d44d60954bfc8cd784658fa9021046a0e8dfe7826f5522c56def38a8f75e01';
      const trivial = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: qsbPrefix + '7551', scriptpubkey_type: 'nonstandard' }] };
      expect(BigInt(Common.getTransactionFlags(trivial)) & TransactionFlags.post_quantum).toEqual(0n);

      const qsbLock = postQuantumTransactions[2].vout.find((v) => v.scriptpubkey.length > 200).scriptpubkey;
      const truncated = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: qsbLock.slice(0, 2000), scriptpubkey_type: 'nonstandard' }] };
      expect(BigInt(Common.getTransactionFlags(truncated)) & TransactionFlags.post_quantum).toEqual(0n);
    });

    test('should flag Binohash PoC and non-v1 PQB locks', () => {
      // minimal DER dummy signature push: 09 30 06 02 01 01 02 01 01 01
      const dummyPush = '09300602010102010101';
      const dummyPool = dummyPush.repeat(50);
      const commitments = 'a988'.repeat(8); // 8x HASH160 EQUALVERIFY
      // Binohash PoC: DEPTH <1B> EQUALVERIFY, pool, commitments, SIZE <1B> EQUALVERIFY, OP_2 CHECKMULTISIG
      const pocScript = '74010a88' + dummyPool + commitments + '82013a8852ae';
      const pocTx = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: pocScript, scriptpubkey_type: 'nonstandard' }] };
      expect(BigInt(Common.getTransactionFlags(pocTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // Non-v1 PQB: DEPTH <1B> EQUALVERIFY, pool, 8x SHA1 EQUALVERIFY, SHA256 OP_0 CHECKSIG, OP_2 CHECKMULTISIG
      const pqbVariant = '74013c88' + dummyPool + 'a788'.repeat(8) + 'a800ac52ae';
      const pqbVariantTx = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: pqbVariant, scriptpubkey_type: 'nonstandard' }] };
      expect(BigInt(Common.getTransactionFlags(pqbVariantTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);
    });

    test('should flag PQSB spends across script wrappers and bare legacy locks, and reject invalid ones', () => {
      // OVER OP_3 PICK CHECKSIGVERIFY OP_3 PICK SIZE 0x3a EQUALVERIFY OVER CHECKSIGVERIFY CODESEPARATOR CHECKSIGVERIFY CHECKSIGVERIFY
      const pqsbRound = '785379ad537982013a8878adabadad';
      const pqsbScript = pqsbRound + '21' + '02' + '11'.repeat(32) + 'ac';

      // P2WSH spend (exact round pattern)
      const p2wshTx = {
        ...randomTransactions[0],
        vin: [{
          ...randomTransactions[0].vin[0],
          prevout: { ...randomTransactions[0].vin[0].prevout, scriptpubkey_type: 'v0_p2wsh', scriptpubkey: '0020' + '00'.repeat(32) },
          witness: ['00', pqsbScript],
        }],
      };
      expect(BigInt(Common.getTransactionFlags(p2wshTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // P2WSH spend (structural PQSB: >=1000 B, >=20 PUSH20s, CODESEPARATOR, SIZE <n> EQUALVERIFY, CHECKSIGVERIFY)
      const push20Run = ('14' + 'aa'.repeat(20)).repeat(60); // 1,260 bytes
      const structuralPqsb = push20Run + '82013b88abad21' + '02' + '11'.repeat(32) + 'ac';
      const structuralP2wshTx = {
        ...randomTransactions[0],
        vin: [{
          ...randomTransactions[0].vin[0],
          prevout: { ...randomTransactions[0].vin[0].prevout, scriptpubkey_type: 'v0_p2wsh', scriptpubkey: '0020' + '00'.repeat(32) },
          witness: ['00', structuralPqsb],
        }],
      };
      expect(BigInt(Common.getTransactionFlags(structuralP2wshTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // Bare legacy PQSB output (>=4000 B with PUSH20s, CODESEPARATOR, SIZE <n> EQUALVERIFY, CHECKMULTISIGVERIFY)
      const legacyBarePqsb = ('14' + 'bb'.repeat(20)).repeat(200) + '82013888ab52af';
      const legacyBareTx = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: legacyBarePqsb, scriptpubkey_type: 'nonstandard' }] };
      expect(BigInt(Common.getTransactionFlags(legacyBareTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // P2SH-P2WSH spend
      const p2shP2wshTx = {
        ...randomTransactions[0],
        vin: [{
          ...randomTransactions[0].vin[0],
          prevout: { ...randomTransactions[0].vin[0].prevout, scriptpubkey_type: 'p2sh', scriptpubkey: 'a914' + '00'.repeat(20) + '87' },
          scriptsig: '220020' + '00'.repeat(32),
          witness: ['00', pqsbScript],
        }],
      };
      expect(BigInt(Common.getTransactionFlags(p2shP2wshTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // P2TR tapscript spend (with annex)
      const controlBlock = 'c0' + 'aa'.repeat(32);
      const p2trTx = {
        ...randomTransactions[0],
        vin: [{
          ...randomTransactions[0].vin[0],
          prevout: { ...randomTransactions[0].vin[0].prevout, scriptpubkey_type: 'v1_p2tr', scriptpubkey: '5120' + '00'.repeat(32) },
          witness: ['00', pqsbScript, controlBlock, '5000'],
        }],
      };
      expect(BigInt(Common.getTransactionFlags(p2trTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // P2SH redeem spend
      const redeemLen = (pqsbScript.length / 2).toString(16).padStart(2, '0');
      const p2shTx = {
        ...randomTransactions[0],
        vin: [{
          ...randomTransactions[0].vin[0],
          prevout: { ...randomTransactions[0].vin[0].prevout, scriptpubkey_type: 'p2sh', scriptpubkey: 'a914' + '00'.repeat(20) + '87' },
          scriptsig: '00' + redeemLen + pqsbScript,
          witness: undefined,
        }],
      };
      expect(BigInt(Common.getTransactionFlags(p2shTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // Bare output with separator-swap round
      const bareTx = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: pqsbScript, scriptpubkey_type: 'nonstandard' }] };
      expect(BigInt(Common.getTransactionFlags(bareTx)) & TransactionFlags.post_quantum).toEqual(TransactionFlags.post_quantum);

      // Mutated PQSB round (OP_DROP instead of OP_CODESEPARATOR) and structural script missing OP_CODESEPARATOR should not match
      const mutated = pqsbScript.replace('78adabadad', '78ad75adad');
      const mutatedTx = {
        ...randomTransactions[0],
        vin: [{
          ...randomTransactions[0].vin[0],
          prevout: { ...randomTransactions[0].vin[0].prevout, scriptpubkey_type: 'v0_p2wsh', scriptpubkey: '0020' + '00'.repeat(32) },
          witness: ['00', mutated],
        }],
      };
      expect(BigInt(Common.getTransactionFlags(mutatedTx)) & TransactionFlags.post_quantum).toEqual(0n);

      const missingCodeSep = push20Run + '82013b8875ad21' + '02' + '11'.repeat(32) + 'ac';
      const missingCodeSepTx = {
        ...randomTransactions[0],
        vin: [{
          ...randomTransactions[0].vin[0],
          prevout: { ...randomTransactions[0].vin[0].prevout, scriptpubkey_type: 'v0_p2wsh', scriptpubkey: '0020' + '00'.repeat(32) },
          witness: ['00', missingCodeSep],
        }],
      };
      expect(BigInt(Common.getTransactionFlags(missingCodeSepTx)) & TransactionFlags.post_quantum).toEqual(0n);

      // OP_RETURN carrying PQ script bytes should not match
      const opReturnTx = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: '6a' + pqsbScript, scriptpubkey_type: 'op_return' }] };
      expect(BigInt(Common.getTransactionFlags(opReturnTx)) & TransactionFlags.post_quantum).toEqual(0n);
    });

    test('should not flag other transactions as post-quantum', () => {
      randomTransactions.forEach((tx) => {
        expect(BigInt(Common.getTransactionFlags(tx)) & TransactionFlags.post_quantum).toEqual(0n);
      });
    });

    test('should not throw on a 4,696-byte script whose last push runs past its end', () => {
      const tx = { ...randomTransactions[0], vout: [{ ...randomTransactions[0].vout[0], scriptpubkey: '6a' + '00'.repeat(4694) + '14', scriptpubkey_type: 'nonstandard' }] };
      expect(BigInt(Common.getTransactionFlags(tx)) & TransactionFlags.post_quantum).toEqual(0n);
    });
  });

  describe('Effective Fee Statistics', () => {
    test('returns safe defaults for blocks with only coinbase', () => {
      const coinbaseTx = { weight: 1000, fee: 0, txid: 'coinbase0' };
      const result = Common.calcEffectiveFeeStatistics([coinbaseTx]);

      expect(result.medianFee).toBe(0);
      expect(result.feeRange).toEqual([0, 0, 0, 0, 0, 0, 0]);
    });

    test('excludes coinbase from fee stats when multiple txs', () => {
      const coinbaseTx = { weight: 1000, fee: 0, txid: 'coinbase0' };
      const tx1 = { weight: 400, fee: 100, txid: 'tx1' }; // vsize 100, rate 1 sat/vB
      const tx2 = { weight: 400, fee: 250, txid: 'tx2' }; // vsize 100, rate 2.5 sat/vB

      const result = Common.calcEffectiveFeeStatistics([coinbaseTx, tx1, tx2]);

      // Verify that coinbase (fee 0) was excluded from stats
      // Fee range min/max should be > 0 (not affected by coinbase's 0 fee)
      expect(result.feeRange[0]).toBeGreaterThan(0); // min fee
      expect(result.feeRange[6]).toBeGreaterThan(0); // max fee
    });
  });
});
