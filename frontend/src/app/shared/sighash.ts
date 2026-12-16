import { hash as sha256 } from '@app/shared/sha256';
import * as secp256k1 from '@noble/secp256k1';
import {
  bigIntToBytes,
  compactSize,
  computeLeafHash,
  hexStringToUint8Array,
  intToBytes,
  parseTaproot,
  SighashFlag,
  taggedHash,
  uint8ArrayToHexString,
} from '@app/shared/transaction.utils';
import { Transaction, Vin, Vout } from '@interfaces/electrs.interface';

export type SigVersion = 'base' | 'witness_v0' | 'tapscript';

export interface SigCheck {
  sig: string;
  pubkey: string;
  version: SigVersion;
  scriptCode: string;
  tapscriptCodeSeparator: number;
}

export type SigResult = boolean | null;

export interface SigChecker {
  readonly mined: boolean; // the chain accepted the spend, so a soft fork rule it breaks wasn't active yet
  check(request: SigCheck): SigResult;
  checkLockTime(lock: number): boolean;
  checkSequence(lock: number): boolean;
}

const LOCKTIME_THRESHOLD = 500_000_000;
const SEQUENCE_FINAL = 0xffffffff;
const SEQUENCE_DISABLED = 0x80000000;
const SEQUENCE_TYPE = 0x00400000;
const SEQUENCE_LOCK_MASK = SEQUENCE_TYPE | 0x0000ffff;
const TAPROOT_HASH_TYPES = [0x00, 0x01, 0x02, 0x03, 0x81, 0x82, 0x83];
const HYBRID_PUBKEY_PREFIXES = [0x06, 0x07];
const MAX_SIG_CHECKS = 500;
const MAX_BASE_SIGHASH_BYTES = 20_000_000;
const ZERO_HASH = new Uint8Array(32);
const BASE_SINGLE_WITHOUT_OUTPUT_HASH = new Uint8Array(32).fill(1, 0, 1);
const BASE_BLANK_OUTPUT = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x00];
const BASE_BLANK_SEQUENCE = [0x00, 0x00, 0x00, 0x00];
const DER_SEQUENCE_TAG = 0x30;
const MIN_LAX_DER_SIG_LENGTH = 8 + 1;

type Bytes = ArrayLike<number>;

if (!secp256k1.hashes.sha256) {
  secp256k1.hashes.sha256 = sha256;
}

function concat(parts: Bytes[]): Uint8Array {
  let length = 0;
  for (const part of parts) {
    length += part.length;
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function hash256(data: Uint8Array): Uint8Array {
  return sha256(sha256(data));
}

function outpoint(vin: Vin): Uint8Array {
  return concat([hexStringToUint8Array(vin.txid).reverse(), intToBytes(vin.vout, 4)]);
}

function sequence(vin: Vin): number[] {
  return intToBytes(Number(vin.sequence), 4);
}

function amount(vout: Vout): number[] {
  return bigIntToBytes(BigInt(vout.value), 8);
}

function withLength(script: Uint8Array): Uint8Array {
  return concat([compactSize(script.length), script]);
}

function scriptPubKey(vout: Vout): Uint8Array {
  return withLength(hexStringToUint8Array(vout.scriptpubkey));
}

function output(vout: Vout): Uint8Array {
  return concat([amount(vout), scriptPubKey(vout)]);
}

function blankInput(vin: Vin, blankSequences: boolean): Uint8Array {
  return concat([outpoint(vin), [0x00], blankSequences ? BASE_BLANK_SEQUENCE : sequence(vin)]);
}

function isSerializableOutput(vout: Vout | null | undefined): boolean {
  return typeof vout?.scriptpubkey === 'string' && Number.isSafeInteger(vout.value) && vout.value >= 0;
}

function isSerializableInput(vin: Vin): boolean {
  return typeof vin.txid === 'string' && Number.isSafeInteger(vin.vout) && Number.isSafeInteger(vin.sequence);
}

// Reads the DER integer that starts at offset in der as 32 big-endian bytes.
// Returns null if it isn't strictly encoded (BIP66), and zero, which makes any signature invalid, if it doesn't fit
function derInteger(der: Uint8Array, offset: number): Uint8Array | null {
  const length = der[offset + 1];
  const value = der.subarray(offset + 2, offset + 2 + length);
  if (der[offset] !== 0x02 || !length || value.length !== length || value[0] & 0x80
    || (length > 1 && value[0] === 0x00 && !(value[1] & 0x80))) {
    return null;
  }
  const trimmed = value[0] === 0x00 ? value.subarray(1) : value;
  const result = new Uint8Array(32);
  if (trimmed.length <= 32) {
    result.set(trimmed, 32 - trimmed.length);
  }
  return result;
}

function derToCompact(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== DER_SEQUENCE_TAG || der[1] !== der.length - 2) {
    return null;
  }
  const sOffset = 4 + der[3];
  if (sOffset + 2 + der[sOffset + 1] !== der.length) {
    return null;
  }
  const r = derInteger(der, 2);
  const s = derInteger(der, sOffset);
  return r && s ? concat([r, s]) : null;
}

export class TxSigChecker implements SigChecker {
  readonly mined: boolean;
  private vin: Vin;
  private ownPrevoutKnown: boolean;
  private allPrevoutsKnown: boolean;
  private txKnown: boolean;
  private checks = 0;
  private baseSighashBytes = 0;
  private sharedHashes = new Map<string, Uint8Array>();
  private tapLeaf: Uint8Array | null = null;
  private annex: Uint8Array | null = null;

  constructor(
    private tx: Transaction,
    private index: number,
  ) {
    this.mined = !!tx.status?.confirmed;
    this.vin = tx.vin[index];
    this.ownPrevoutKnown = isSerializableOutput(this.vin.prevout);
    this.allPrevoutsKnown = tx.vin.every(vin => isSerializableOutput(vin.prevout));
    this.txKnown = Number.isSafeInteger(tx.version) && Number.isSafeInteger(tx.locktime)
      && tx.vin.every(isSerializableInput) && tx.vout.every(isSerializableOutput);
  }

  // Returns whether request.sig is a valid signature of this input by request.pubkey under request.version, or null
  // when that can't be told: data the sighash needs is missing, the key type or signature encoding isn't supported,
  // or the work already done reached MAX_SIG_CHECKS or MAX_BASE_SIGHASH_BYTES
  check(request: SigCheck): SigResult {
    if (!this.txKnown || !this.prevoutsKnown(request.version)
      || this.checks >= MAX_SIG_CHECKS || this.baseSighashBytes >= MAX_BASE_SIGHASH_BYTES) {
      return null;
    }
    this.checks++;
    const sig = hexStringToUint8Array(request.sig);
    const pubkey = hexStringToUint8Array(request.pubkey);
    if (request.version === 'tapscript') {
      return this.checkSchnorr(sig, pubkey, request.tapscriptCodeSeparator);
    }
    return this.checkEcdsa(sig, pubkey, hexStringToUint8Array(request.scriptCode), request.version === 'base');
  }

  checkLockTime(lock: number): boolean {
    const { locktime } = this.tx;
    return (lock < LOCKTIME_THRESHOLD) === (locktime < LOCKTIME_THRESHOLD)
      && lock <= locktime && Number(this.vin.sequence) !== SEQUENCE_FINAL;
  }

  checkSequence(lock: number): boolean {
    const ownSequence = Number(this.vin.sequence);
    if ((this.tx.version >>> 0) < 2 || ownSequence & SEQUENCE_DISABLED) {
      return false;
    }
    return (lock & SEQUENCE_TYPE) === (ownSequence & SEQUENCE_TYPE)
      && (lock & SEQUENCE_LOCK_MASK) <= (ownSequence & SEQUENCE_LOCK_MASK);
  }

  private prevoutsKnown(version: SigVersion): boolean {
    if (version === 'base') {
      return true;
    }
    return version === 'tapscript' ? this.allPrevoutsKnown : this.ownPrevoutKnown;
  }

  // Verifies sig (DER plus hash type byte) by pubkey over scriptCode, with the pre-segwit sighash when base is set.
  // Null for a base signature only a lax DER parser could read: valid before BIP66, not minable since
  private checkEcdsa(sig: Uint8Array, pubkey: Uint8Array, scriptCode: Uint8Array, base: boolean): SigResult {
    if (HYBRID_PUBKEY_PREFIXES.includes(pubkey[0])) {
      return null;
    }
    const compact = derToCompact(sig.subarray(0, -1));
    if (!compact) {
      if (base && sig[0] === DER_SEQUENCE_TAG && sig.length >= MIN_LAX_DER_SIG_LENGTH) {
        return null;
      }
      return false;
    }
    const hashType = sig[sig.length - 1];
    const message = base ? this.baseSighash(scriptCode, hashType) : this.segwitSighash(scriptCode, hashType);
    try {
      return secp256k1.verify(compact, message, pubkey, { prehash: false, lowS: false });
    } catch {
      return false;
    }
  }

  private checkSchnorr(sig: Uint8Array, pubkey: Uint8Array, codeSeparator: number): boolean {
    if (sig.length !== 64 && sig.length !== 65) {
      return false;
    }
    const hashType = sig.length === 65 ? sig[64] : 0x00;
    if (sig.length === 65 && hashType === 0x00) {
      return false;
    }
    const message = this.taprootSighash(hashType, codeSeparator);
    if (!message) {
      return false;
    }
    try {
      return secp256k1.schnorr.verify(sig.slice(0, 64), message, pubkey);
    } catch {
      return false;
    }
  }

  private shared(name: string, build: () => Uint8Array): Uint8Array {
    let hash = this.sharedHashes.get(name);
    if (!hash) {
      hash = build();
      this.sharedHashes.set(name, hash);
    }
    return hash;
  }

  private baseSighash(scriptCode: Uint8Array, hashType: number): Uint8Array {
    const { tx, index, vin } = this;
    const outputType = hashType & 0x1f;
    if (outputType === SighashFlag.SINGLE && index >= tx.vout.length) {
      return BASE_SINGLE_WITHOUT_OUTPUT_HASH;
    }
    const parts: Bytes[] = [intToBytes(tx.version, 4)];
    const ownInput = concat([outpoint(vin), withLength(scriptCode), sequence(vin)]);
    if (hashType & SighashFlag.ANYONECANPAY) {
      parts.push([1], ownInput);
    } else {
      const blankSequences = outputType === SighashFlag.SINGLE || outputType === SighashFlag.NONE;
      parts.push(
        compactSize(tx.vin.length),
        this.blankInputs(0, index, blankSequences),
        ownInput,
        this.blankInputs(index + 1, tx.vin.length, blankSequences),
      );
    }
    if (outputType === SighashFlag.NONE) {
      parts.push([0]);
    } else if (outputType === SighashFlag.SINGLE) {
      parts.push(this.shared('baseSingleOutputs', () => concat([
        compactSize(index + 1),
        ...Array<number[]>(index).fill(BASE_BLANK_OUTPUT),
        output(tx.vout[index]),
      ])));
    } else {
      parts.push(this.shared('baseOutputs', () => concat([compactSize(tx.vout.length), ...tx.vout.map(output)])));
    }
    parts.push(intToBytes(tx.locktime, 4), intToBytes(hashType, 4));
    const preimage = concat(parts);
    this.baseSighashBytes += preimage.length;
    return hash256(preimage);
  }

  private blankInputs(start: number, end: number, blankSequences: boolean): Uint8Array {
    const name = `baseInputs:${start}:${blankSequences}`;
    return this.shared(name, () => concat(this.tx.vin.slice(start, end).map(txVin => blankInput(txVin, blankSequences))));
  }

  private segwitSighash(scriptCode: Uint8Array, hashType: number): Uint8Array {
    const { tx, index, vin } = this;
    const base = hashType & 0x1f;
    const anyoneCanPay = !!(hashType & SighashFlag.ANYONECANPAY);
    const signsAllOutputs = base !== SighashFlag.SINGLE && base !== SighashFlag.NONE;
    let hashOutputs: Uint8Array = ZERO_HASH;
    if (signsAllOutputs) {
      hashOutputs = this.shared('hashOutputs', () => hash256(concat(tx.vout.map(output))));
    } else if (base === SighashFlag.SINGLE && index < tx.vout.length) {
      hashOutputs = this.shared('hashSingleOutput', () => hash256(output(tx.vout[index])));
    }
    const hashPrevouts = this.shared('hashPrevouts', () => hash256(concat(tx.vin.map(outpoint))));
    const hashSequence = this.shared('hashSequence', () => hash256(concat(tx.vin.map(sequence))));
    return hash256(concat([
      intToBytes(tx.version, 4),
      anyoneCanPay ? ZERO_HASH : hashPrevouts,
      anyoneCanPay || !signsAllOutputs ? ZERO_HASH : hashSequence,
      outpoint(vin),
      withLength(scriptCode),
      amount(vin.prevout),
      sequence(vin),
      hashOutputs,
      intToBytes(tx.locktime, 4),
      intToBytes(hashType, 4),
    ]));
  }

  private taprootSighash(hashType: number, codeSeparator: number): Uint8Array | null {
    const { tx, index, vin } = this;
    if (!TAPROOT_HASH_TYPES.includes(hashType)) {
      return null;
    }
    this.loadTapLeaf();
    if (!this.tapLeaf) {
      return null;
    }
    const outputType = hashType === SighashFlag.DEFAULT ? SighashFlag.ALL : hashType & 0x03;
    const anyoneCanPay = !!(hashType & SighashFlag.ANYONECANPAY);
    const parts: Bytes[] = [[0x00, hashType], intToBytes(tx.version, 4), intToBytes(tx.locktime, 4)];
    if (!anyoneCanPay) {
      parts.push(
        this.shared('shaPrevouts', () => sha256(concat(tx.vin.map(outpoint)))),
        this.shared('shaAmounts', () => sha256(concat(tx.vin.map(txVin => amount(txVin.prevout))))),
        this.shared('shaScriptPubKeys', () => sha256(concat(tx.vin.map(txVin => scriptPubKey(txVin.prevout))))),
        this.shared('shaSequences', () => sha256(concat(tx.vin.map(sequence)))),
      );
    }
    if (outputType === SighashFlag.ALL) {
      parts.push(this.shared('shaOutputs', () => sha256(concat(tx.vout.map(output)))));
    }
    parts.push([2 + (this.annex ? 1 : 0)]);
    if (anyoneCanPay) {
      parts.push(outpoint(vin), amount(vin.prevout), scriptPubKey(vin.prevout), sequence(vin));
    } else {
      parts.push(intToBytes(index, 4));
    }
    const annex = this.annex;
    if (annex) {
      parts.push(this.shared('shaAnnex', () => sha256(withLength(annex))));
    }
    if (outputType === SighashFlag.SINGLE) {
      if (index >= tx.vout.length) {
        return null;
      }
      parts.push(this.shared('shaSingleOutput', () => sha256(output(tx.vout[index]))));
    }
    parts.push(this.tapLeaf, [0x00], intToBytes(codeSeparator, 4));
    return hexStringToUint8Array(taggedHash('TapSighash', uint8ArrayToHexString(concat(parts))));
  }

  private loadTapLeaf(): void {
    if (this.tapLeaf) {
      return;
    }
    const taproot = this.vin.taprootInfo ?? parseTaproot(this.vin.witness || []);
    if (!taproot?.scriptPath) {
      return;
    }
    this.tapLeaf = hexStringToUint8Array(computeLeafHash(taproot.scriptPath.script, taproot.scriptPath.leafVersion));
    this.annex = taproot.annex ? hexStringToUint8Array(taproot.annex) : null;
  }
}
