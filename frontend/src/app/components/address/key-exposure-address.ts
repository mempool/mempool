import type { Address } from '@interfaces/electrs.interface';
import type { KeyExposureAddress, KeyExposureRelatedAddress } from '@interfaces/key-exposure.interface';

const SPENT = $localize`:key-exposure.address-spent:Key revealed by an earlier spend`;
const REUSE = $localize`:@@pubkey.reused-addresses-group:Key revealed by reuse`;

interface AddressExposure {
  state: 'design' | 'reuse' | 'broadcast' | 'post-quantum' | 'unclassified' | 'unknown';
  label: string;
  description?: string;
  height?: number;
  revealedInTxid?: string;
}

export function addressExposure(lookup: KeyExposureAddress, confirmedSpends: number, pendingSpends: number): AddressExposure {
  const { category, state, reason, height } = lookup;
  if (state === 'post-quantum') {
    return { state, label: $localize`:@@pubkey.address-post-quantum:Post-quantum script`, height };
  }
  if (category === 'p2pk' || category === 'p2tr') {
    const description = category === 'p2pk' ? $localize`:@@pubkey.address-p2pk:Public key in output`
      : $localize`:@@pubkey.address-p2tr:Tweaked public key in output`;
    return { state: 'design', label: $localize`:@@pubkey.keys-in-output-group:Key in output`, description, height };
  }
  if (reason === 'spent' || reason === 'other-script' || reason === 'cross-type') {
    const description = reason === 'spent' ? SPENT : $localize`:@@pubkey.address-other-script:Key revealed elsewhere on chain`;
    return { state: 'reuse', label: REUSE, description, height, revealedInTxid: lookup.revealedInTxid };
  }
  const hasSpent = confirmedSpends > 0 || pendingSpends > 0;
  if ((category === 'p2pkh' || category === 'p2wpkh') && hasSpent) {
    const description = confirmedSpends > 0 ? SPENT : $localize`:@@pubkey.address-mempool-spend:Key revealed by an unconfirmed spend`;
    return { state: 'reuse', label: REUSE, description, height };
  }
  if (state === 'unclassified') {
    return { state, label: $localize`:@@pubkey.unclassified:Unclassified`, height };
  }
  const scriptHash = category === 'p2sh' || category === 'p2wsh';
  if (scriptHash && state === 'unknown' && hasSpent) {
    return { state, label: $localize`:@@pubkey.unknown:Unknown`, description: $localize`:@@pubkey.spend-missing:Spend recorded`, height };
  }
  const description = scriptHash ? $localize`:@@pubkey.script-at-spend:Spending reveals the script, which may use no key`
    : $localize`:@@pubkey.key-at-spend:Spending reveals the key`;
  return { state: 'broadcast', label: $localize`:@@pubkey.hidden-until-spent:Hidden until spent`, description, height };
}

export const relatedAddressLabels: Record<KeyExposureRelatedAddress['kind'], string> = {
  'p2pkh-compressed': $localize`:key-exposure.related-p2pkh-compressed:P2PKH (compressed)`,
  'p2pkh-uncompressed': $localize`:key-exposure.related-p2pkh-uncompressed:P2PKH (uncompressed)`,
  'p2wpkh': $localize`:key-exposure.related-p2wpkh:P2WPKH`,
  'p2sh-p2wpkh': $localize`:key-exposure.related-p2sh-p2wpkh:P2SH-P2WPKH`,
};

export function addressBalance({ chain_stats: chain, mempool_stats: mempool }: Address): number {
  return chain.funded_txo_sum - chain.spent_txo_sum + mempool.funded_txo_sum - mempool.spent_txo_sum;
}
