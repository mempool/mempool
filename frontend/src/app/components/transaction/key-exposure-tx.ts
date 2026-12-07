import type { Transaction, Vin, Vout } from '@interfaces/electrs.interface';
import type { KeyExposureScripts } from '@interfaces/key-exposure.interface';

const otherScriptReason = $localize`:Output key visibility reason@@pubkey.other-script:Key revealed elsewhere on chain`;
const outputKeyReasons = {
  p2pk: $localize`:Output key visibility reason@@pubkey.key-in-output:Public key in output`,
  p2ms: $localize`:Output key visibility reason@@pubkey.keys-in-output:Public keys in output`,
  p2tr: $localize`:Output key visibility reason@@pubkey.tweaked-key-in-output:Tweaked public key in output`,
};
const exposureReasons = {
  'spent': $localize`:key-exposure.earlier-spend|Output key visibility reason:Key revealed by an earlier spend`,
  'cross-type': otherScriptReason,
  'other-script': otherScriptReason,
  'local': $localize`:key-exposure.this-transaction|Output key visibility reason:Key revealed by this transaction`,
};

const publicKey = '(?:0[23][0-9a-f]{64}|0[467][0-9a-f]{128})';
const publicKeyPush = new RegExp(`(?:^|\\s)OP_(?:PUSHBYTES_(?:33|65)|PUSHDATA[124])\\s+${publicKey}(?=\\s|$)`, 'i');
const witnessPublicKey = new RegExp(`^${publicKey}$`, 'i');

function revealsPublicKey(input: Vin): boolean {
  const type = input.prevout?.scriptpubkey_type;
  switch (type) {
    case 'p2pkh':
    case 'v0_p2wpkh':
      return true;
    case 'p2sh':
      return publicKeyPush.test(input.inner_redeemscript_asm ?? '')
        || publicKeyPush.test(input.inner_witnessscript_asm ?? '')
        || (/^OP_0 OP_PUSHBYTES_20 [0-9a-f]{40}$/i.test(input.inner_redeemscript_asm ?? '')
          && input.witness?.length === 2 && witnessPublicKey.test(input.witness[1]));
    case 'v0_p2wsh':
      return publicKeyPush.test(input.inner_witnessscript_asm ?? '');
    default:
      return false;
  }
}

function unspentOutputs(tx: Transaction): { output: Vout; index: number }[] {
  if (tx.status.confirmed && tx.status.block_height === 0) {
    return [];
  }
  return tx.vout.map((output, index) => ({ output, index })).filter(({ output, index }) =>
    tx._outspends?.[index]?.spent === false && output.scriptpubkey_type !== 'op_return' && output.scriptpubkey.length <= 20000);
}

export function getKeyExposureScripts(tx: Transaction): string[] {
  return [...new Set(unspentOutputs(tx).map(({ output }) => output.scriptpubkey))];
}

export type KeyExposureBadges = Record<number, { category: 'design' | 'reuse' | 'post-quantum'; reason: string; height?: number; revealedInTxid?: string }>;

export function getKeyExposureBadges(tx: Transaction, scripts: string[], lookup: KeyExposureScripts | null): KeyExposureBadges {
  const byScript = new Map(scripts.map((script, index) => [script, lookup?.results[index]]));
  const inputScripts = new Set(tx.vin.filter(revealsPublicKey).map(input => input.prevout.scriptpubkey));
  const badges: KeyExposureBadges = {};
  for (const { output, index } of unspentOutputs(tx)) {
    const result = byScript.get(output.scriptpubkey);
    if (result?.state === 'post-quantum') {
      badges[index] = {
        category: 'post-quantum',
        height: lookup.height,
        reason: $localize`:@@pubkey.post-quantum-definition:These scripts are designed to resist quantum attacks even when their keys are known.`,
      };
      continue;
    }
    const chainReason = result?.state === 'exposed' ? result.reason : null;
    const reason = !result?.revealedInTxid && inputScripts.has(output.scriptpubkey) ? 'local' : chainReason;
    if (reason) {
      badges[index] = {
        category: reason === 'key-in-output' ? 'design' : 'reuse',
        height: lookup?.height,
        revealedInTxid: result?.revealedInTxid,
        reason: reason === 'key-in-output' ? outputKeyReasons[result.category] ?? outputKeyReasons.p2pk : exposureReasons[reason],
      };
    }
  }
  return badges;
}
