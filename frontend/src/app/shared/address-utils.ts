import '@angular/localize/init';
import { extractInputWitnessScriptHex, extractLastPushHex, postQuantumScheme, PostQuantumScheme, POST_QUANTUM_SCHEMES, ScriptInfo, isPoint } from '@app/shared/script.utils';
import { Vin, Vout } from '@interfaces/electrs.interface';
import { BECH32_CHARS_LW, BASE58_CHARS, HEX_CHARS } from '@app/shared/regex.utils';
import { hash160, parseTaproot } from './transaction.utils';

export type AddressType = 'fee'
  | 'empty'
  | 'provably_unspendable'
  | 'op_return'
  | 'multisig'
  | 'p2pk'
  | 'p2pkh'
  | 'p2sh'
  | 'p2sh-p2wpkh'
  | 'p2sh-p2wsh'
  | 'v0_p2wpkh'
  | 'v0_p2wsh'
  | 'v1_p2tr'
  | 'confidential'
  | 'anchor'
  | 'nonstandard'
  | 'unknown'

const ADDRESS_PREFIXES = {
  mainnet: {
    base58: {
      pubkey: ['1'],
      script: ['3'],
    },
    bech32: 'bc1',
  },
  testnet: {
    base58: {
      pubkey: ['m', 'n'],
      script: '2',
    },
    bech32: 'tb1',
  },
  testnet4: {
    base58: {
      pubkey: ['m', 'n'],
      script: '2',
    },
    bech32: 'tb1',
  },
  signet: {
    base58: {
      pubkey: ['m', 'n'],
      script: '2',
    },
    bech32: 'tb1',
  },
  regtest: {
    base58: {
      pubkey: ['m', 'n'],
      script: '2',
    },
    bech32: 'bcrt1',
  },
  liquid: {
    base58: {
      pubkey: ['P','Q'],
      script: ['G','H'],
      confidential: ['V'],
    },
    bech32: 'ex1',
    confidential: 'lq1',
  },
  liquidtestnet: {
    base58: {
      pubkey: ['F'],
      script: ['8','9'],
      confidential: ['V'], // TODO: check if this is actually correct
    },
    bech32: 'tex1',
    confidential: 'tlq1',
  },
};

// precompiled regexes for common address types (excluding prefixes)
const base58Regex = RegExp('^' + BASE58_CHARS + '{26,34}$');
const confidentialb58Regex = RegExp('^[TJ]' + BASE58_CHARS + '{78}$');
const p2wpkhRegex = RegExp('^q' + BECH32_CHARS_LW + '{38}$');
const p2wshRegex = RegExp('^q' + BECH32_CHARS_LW + '{58}$');
const p2trRegex = RegExp('^p' + BECH32_CHARS_LW + '{58}$');
const pubkeyRegex = RegExp('^' + `(04${HEX_CHARS}{128})|(0[23]${HEX_CHARS}{64})$`);
const pubkeyPushRegex = RegExp(`OP_PUSHBYTES_(?:33|65) (${HEX_CHARS}+)`, 'g');
const hash160PushRegex = RegExp(`OP_PUSHBYTES_20 (${HEX_CHARS}{40})`, 'g');
const dataPushRegex = RegExp(`OP_PUSH(?:BYTES_\\d+|DATA[124]) (${HEX_CHARS}+)`, 'g');

const PUBKEY_IN_OUTPUT_TYPES: AddressType[] = ['p2pk', 'multisig', 'v1_p2tr'];
const PUBKEY_IN_INPUT_TYPES: AddressType[] = ['p2pkh', 'v0_p2wpkh', 'p2sh-p2wpkh'];
const SCRIPT_HASH_TYPES: AddressType[] = ['p2sh', 'p2sh-p2wsh', 'v0_p2wsh'];

function getPushedData(asm: string, pushRegex: RegExp): string[] {
  const pushes: string[] = [];
  for (const match of asm.matchAll(pushRegex)) {
    pushes.push(match[1].toLowerCase());
  }
  return pushes;
}

function inputRevealsPubkey(vin: Vin): boolean {
  const scriptAsm = vin.inner_witnessscript_asm || vin.inner_redeemscript_asm;
  if (!scriptAsm) {
    return false;
  }
  if (getPushedData(scriptAsm, pubkeyPushRegex).some(isPoint)) {
    return true;
  }
  const committedHashes = new Set(getPushedData(scriptAsm, hash160PushRegex));
  if (!committedHashes.size) {
    return false;
  }
  const stack = vin.inner_witnessscript_asm
    ? vin.witness || []
    : getPushedData(vin.scriptsig_asm || '', dataPushRegex);
  for (const item of stack.slice(0, -1)) {
    if (isPoint(item) && committedHashes.has(hash160(item))) {
      return true;
    }
  }
  return false;
}

export function detectAddressType(address: string, network: string): AddressType {
  network = network || 'mainnet';
  // normal address types
  const firstChar = address.substring(0, 1);
  if (ADDRESS_PREFIXES[network].base58.pubkey.includes(firstChar) && base58Regex.test(address.slice(1))) {
    return 'p2pkh';
  } else if (ADDRESS_PREFIXES[network].base58.script.includes(firstChar) && base58Regex.test(address.slice(1))) {
    return 'p2sh';
  } else if (address.startsWith(ADDRESS_PREFIXES[network].bech32)) {
    const suffix = address.slice(ADDRESS_PREFIXES[network].bech32.length);
    if (p2wpkhRegex.test(suffix)) {
      return 'v0_p2wpkh';
    } else if (p2wshRegex.test(suffix)) {
      return 'v0_p2wsh';
    } else if (p2trRegex.test(suffix)) {
      return 'v1_p2tr';
    }
  }

  // p2pk
  if (pubkeyRegex.test(address)) {
    return 'p2pk';
  }

  // liquid-specific types
  if (network.startsWith('liquid')) {
    if (ADDRESS_PREFIXES[network].base58.confidential.includes(firstChar) && confidentialb58Regex.test(address.slice(1))) {
      return 'confidential';
    } else if (address.startsWith(ADDRESS_PREFIXES[network].confidential)) {
      return 'confidential';
    }
  }

  return 'unknown';
}

/**
 * Parses & classifies address types + properties from address strings
 *
 * can optionally augment this data with examples of spends from the address,
 * e.g. to classify revealed scripts for scripthash-type addresses.
 */
export class AddressTypeInfo {
  network: string;
  address: string;
  type: AddressType;
  // script data
  scripts: Map<string, ScriptInfo>; // raw script
  // flags
  isMultisig?: { m: number, n: number };
  tapscript?: boolean;
  simplicity?: boolean;
  postQuantum?: boolean;
  hasPubkey: boolean;

  constructor (network: string, address: string, type?: AddressType, vin?: Vin[], vout?: Vout) {
    this.network = network;
    this.address = address;
    this.scripts = new Map();
    if (type) {
      this.type = type;
    } else {
      this.type = detectAddressType(address, network);
    }
    this.hasPubkey = PUBKEY_IN_OUTPUT_TYPES.includes(this.type);
    this.processInputs(vin);
    if (vout) {
      this.processOutput(vout);
    }
  }

  public clone(): AddressTypeInfo {
    const cloned = new AddressTypeInfo(this.network, this.address, this.type);
    cloned.scripts = new Map(Array.from(this.scripts, ([key, value]) => [key, value?.clone()]));
    cloned.isMultisig = this.isMultisig;
    cloned.tapscript = this.tapscript;
    cloned.simplicity = this.simplicity;
    cloned.postQuantum = this.postQuantum;
    cloned.hasPubkey = this.hasPubkey;
    return cloned;
  }

  public isPubkeyExposed(fundedCount: number, spentCount: number): boolean {
    if (this.postQuantum) {
      return false;
    }
    if (PUBKEY_IN_OUTPUT_TYPES.includes(this.type)) {
      return fundedCount > 0;
    }
    return spentCount > 0 && (this.hasPubkey || PUBKEY_IN_INPUT_TYPES.includes(this.type));
  }

  public processInputs(vin: Vin[] = [], vinIds: string[] = []): void {
    // taproot can have multiple script paths
    if (this.type === 'v1_p2tr') {
      for (let i = 0; i < vin.length; i++) {
        const v = vin[i];
        if (!v.taprootInfo) {
          v.taprootInfo = parseTaproot(v.witness);
        }
        const taprootInfo = v.taprootInfo;
        if (taprootInfo.scriptPath) {
          if (taprootInfo.scriptPath.leafVersion === 0xc0 && v.inner_witnessscript_asm) {
            this.tapscript = true;
            this.processScript(new ScriptInfo('inner_witnessscript', taprootInfo.scriptPath.script, v.inner_witnessscript_asm, v.witness, taprootInfo, vinIds?.[i]));
          } else if (this.network === 'liquid' || this.network === 'liquidtestnet' && taprootInfo.scriptPath.leafVersion === 0xbe) {
            this.simplicity = true;
            v.inner_simplicityscript = v.witness[1];
            this.processScript(new ScriptInfo('inner_simplicityscript', taprootInfo.scriptPath.simplicityScript, null, v.witness, taprootInfo, vinIds?.[i]));
          }
        }
      }
    // for single-script types, if we've seen one input we've seen them all
    } else if (['p2sh', 'v0_p2wsh'].includes(this.type)) {
      if (!this.scripts.size && vin.length) {
        const v = vin[0];
        // wrapped segwit
        if (this.type === 'p2sh' && v.witness?.length) {
          if (v.scriptsig.startsWith('160014')) {
            this.type = 'p2sh-p2wpkh';
          } else if (v.scriptsig.startsWith('220020')) {
            this.type = 'p2sh-p2wsh';
          }
        }
        // real script
        if (this.type !== 'p2sh-p2wpkh') {
          if (v.inner_witnessscript_asm) {
            const witnessHex = extractInputWitnessScriptHex({ prevout: { scriptpubkey_type: this.type === 'v0_p2wsh' ? 'v0_p2wsh' : 'p2sh' }, witness: v.witness, scriptsig: v.scriptsig });
            this.processScript(new ScriptInfo('inner_witnessscript', witnessHex, v.inner_witnessscript_asm, v.witness));
          } else if (v.inner_redeemscript_asm) {
            this.processScript(new ScriptInfo('inner_redeemscript', extractLastPushHex(v.scriptsig), v.inner_redeemscript_asm, v.witness));
          } else if (v.scriptsig || v.scriptsig_asm) {
            this.processScript(new ScriptInfo('scriptsig', v.scriptsig, v.scriptsig_asm, v.witness));
          }
        }
      }
    } else if (this.type === 'multisig') {
      if (vin.length) {
        const v = vin[0];
        this.processScript(new ScriptInfo('scriptpubkey', v.prevout.scriptpubkey, v.prevout.scriptpubkey_asm));
      }
    } else if (this.type === 'unknown' || this.type === 'nonstandard') {
      for (const v of vin) {
        if (v.prevout?.scriptpubkey === '51024e73') {
          this.type = 'anchor';
        } else if (v.prevout?.scriptpubkey_type !== 'op_return' && postQuantumScheme(v.prevout?.scriptpubkey)) {
          this.processScript(new ScriptInfo('scriptpubkey', v.prevout.scriptpubkey, v.prevout.scriptpubkey_asm));
        }
      }
    }
    if (!this.hasPubkey) {
      this.hasPubkey = this.inputsRevealPubkey(vin);
    }
  }

  private inputsRevealPubkey(vin: Vin[]): boolean {
    if (PUBKEY_IN_INPUT_TYPES.includes(this.type)) {
      return vin.length > 0;
    }
    return SCRIPT_HASH_TYPES.includes(this.type) && vin.some(inputRevealsPubkey);
  }

  public processOutput(output: Vout): void {
    if (this.type === 'multisig') {
      if (!this.scripts.size) {
        this.processScript(new ScriptInfo('scriptpubkey', output.scriptpubkey, output.scriptpubkey_asm));
      }
    } else if (this.type === 'unknown' || this.type === 'nonstandard') {
      if (output.scriptpubkey === '51024e73') {
        this.type = 'anchor';
      } else if (output.scriptpubkey_type !== 'op_return' && postQuantumScheme(output.scriptpubkey)) {
        this.processScript(new ScriptInfo('scriptpubkey', output.scriptpubkey, output.scriptpubkey_asm));
      }
    }
  }

  public compareTo(other: AddressTypeInfo): AddressSimilarityResult {
    return compareAddresses(this.address, other.address, this.network);
  }

  public compareToString(other: string): AddressSimilarityResult {
    if (other === this.address) {
      return { status: 'identical' };
    }
    const otherInfo = new AddressTypeInfo(this.network, other);
    return this.compareTo(otherInfo);
  }

  public processScript(script: ScriptInfo): boolean {
    if (this.scripts.has(script.key)) {
      return false;
    }
    this.scripts.set(script.key, script);
    if (script.template?.type === 'multisig') {
      this.isMultisig = { m: script.template['m'], n: script.template['n'] };
    }
    if (POST_QUANTUM_SCHEMES.includes(script.template?.type as PostQuantumScheme)) {
      this.postQuantum = true;
    }
    return true;
  }
}

export interface AddressMatch {
  prefix: string;
  postfix: string;
}

export interface AddressSimilarity {
  status: 'comparable';
  score: number;
  left: AddressMatch;
  right: AddressMatch;
}
export type AddressSimilarityResult =
  | { status: 'identical' }
  | { status: 'incomparable' }
  | AddressSimilarity;

export const ADDRESS_SIMILARITY_THRESHOLD = 1_000_000; // 1 false positive per ~1 million comparisons

function fuzzyPrefixMatch(a: string, b: string, rtl: boolean = false): { score: number, matchA: string, matchB: string } {
  let score = 0;
  let gap = false;
  let done = false;

  let ai = 0;
  let bi = 0;
  let prefixA = '';
  let prefixB = '';
  if (rtl) {
    a = a.split('').reverse().join('');
    b = b.split('').reverse().join('');
  }

  let discounted = false;
  while (ai < a.length && bi < b.length && !done) {
    if (a[ai] === b[bi]) {
      // matching characters
      prefixA += a[ai];
      prefixB += b[bi];
      if (discounted) {
        score += 0.5;
      } else {
        score ++;
      }
      discounted = false;
      ai++;
      bi++;
    } else if (!gap) {
      // try looking ahead in both strings to find the best match
      const nextMatchA = (ai + 1 < a.length && a[ai + 1] === b[bi]);
      const nextMatchB = (bi + 1 < b.length && a[ai] === b[bi + 1]);
      const nextMatchBoth = (ai + 1 < a.length && bi + 1 < b.length && a[ai + 1] === b[bi + 1]);
      if (nextMatchBoth) {
        // single differing character
        prefixA += a[ai];
        prefixB += b[bi];
        ai++;
        bi++;
      } else if (nextMatchA) {
        // character missing in b
        prefixA += a[ai];
        ai++;
      } else if (nextMatchB) {
        // character missing in a
        prefixB += b[bi];
        bi++;
      } else {
        ai++;
        bi++;
      }
      gap = true;
      discounted = true;
    } else {
      done = true;
    }
  }

  if (rtl) {
    prefixA = prefixA.split('').reverse().join('');
    prefixB = prefixB.split('').reverse().join('');
  }

  return { score, matchA: prefixA, matchB: prefixB };
}

export function compareAddressInfo(a: AddressTypeInfo, b: AddressTypeInfo): AddressSimilarityResult {
  if (a.address === b.address) {
    return { status: 'identical' };
  }
  if (a.type !== b.type) {
    return { status: 'incomparable' };
  }
  if (!['p2pkh', 'p2sh', 'p2sh-p2wpkh', 'p2sh-p2wsh', 'v0_p2wpkh', 'v0_p2wsh', 'v1_p2tr'].includes(a.type)) {
    return { status: 'incomparable' };
  }
  const isBase58 = a.type === 'p2pkh' || a.type === 'p2sh';

  const left = fuzzyPrefixMatch(a.address, b.address);
  const right = fuzzyPrefixMatch(a.address, b.address, true);
  // depending on address type, some number of matching prefix characters are guaranteed
  const prefixScore = isBase58 ? 1 : (ADDRESS_PREFIXES[a.network || 'mainnet'].bech32.length + 1);

  // add the two scores together
  const totalScore = left.score + right.score - prefixScore;

  // adjust for the size of the alphabet (58 vs 32)
  const normalizedScore = Math.pow(isBase58 ? 58 : 32, totalScore);

  return {
    status: 'comparable',
    score: normalizedScore,
    left: {
      prefix: left.matchA,
      postfix: right.matchA,
    },
    right: {
      prefix: left.matchB,
      postfix: right.matchB,
    },
  };
}

export function compareAddresses(a: string, b: string, network: string): AddressSimilarityResult {
  if (a === b) {
    return { status: 'identical' };
  }
  const aInfo = new AddressTypeInfo(network, a);
  return aInfo.compareToString(b);
}

// avoids the overhead of creating AddressTypeInfo objects for each address,
// but a and b *MUST* be valid normalized addresses, of the same valid type
export function checkedCompareAddressStrings(a: string, b: string, type: AddressType, network: string): AddressSimilarityResult {
  return compareAddressInfo(
    { address: a, type: type, network: network } as AddressTypeInfo,
    { address: b, type: type, network: network } as AddressTypeInfo,
  );
}

