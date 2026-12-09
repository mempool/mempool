import { dates } from './i18n/dates';
import { ParsedTaproot } from './transaction.utils';
import { hash } from './sha256';
import { bytesToHex, hexToBytes } from './ord/inscription.utils';

const opcodes = {
  OP_FALSE: 0,
  OP_0: 0,
  OP_PUSHDATA1: 76,
  OP_PUSHDATA2: 77,
  OP_PUSHDATA4: 78,
  OP_1NEGATE: 79,
  OP_PUSHNUM_NEG1: 79,
  OP_RESERVED: 80,
  OP_TRUE: 81,
  OP_1: 81,
  OP_2: 82,
  OP_3: 83,
  OP_4: 84,
  OP_5: 85,
  OP_6: 86,
  OP_7: 87,
  OP_8: 88,
  OP_9: 89,
  OP_10: 90,
  OP_11: 91,
  OP_12: 92,
  OP_13: 93,
  OP_14: 94,
  OP_15: 95,
  OP_16: 96,
  OP_PUSHNUM_1: 81,
  OP_PUSHNUM_2: 82,
  OP_PUSHNUM_3: 83,
  OP_PUSHNUM_4: 84,
  OP_PUSHNUM_5: 85,
  OP_PUSHNUM_6: 86,
  OP_PUSHNUM_7: 87,
  OP_PUSHNUM_8: 88,
  OP_PUSHNUM_9: 89,
  OP_PUSHNUM_10: 90,
  OP_PUSHNUM_11: 91,
  OP_PUSHNUM_12: 92,
  OP_PUSHNUM_13: 93,
  OP_PUSHNUM_14: 94,
  OP_PUSHNUM_15: 95,
  OP_PUSHNUM_16: 96,
  OP_NOP: 97,
  OP_VER: 98,
  OP_IF: 99,
  OP_NOTIF: 100,
  OP_VERIF: 101,
  OP_VERNOTIF: 102,
  OP_ELSE: 103,
  OP_ENDIF: 104,
  OP_VERIFY: 105,
  OP_RETURN: 106,
  OP_TOALTSTACK: 107,
  OP_FROMALTSTACK: 108,
  OP_2DROP: 109,
  OP_2DUP: 110,
  OP_3DUP: 111,
  OP_2OVER: 112,
  OP_2ROT: 113,
  OP_2SWAP: 114,
  OP_IFDUP: 115,
  OP_DEPTH: 116,
  OP_DROP: 117,
  OP_DUP: 118,
  OP_NIP: 119,
  OP_OVER: 120,
  OP_PICK: 121,
  OP_ROLL: 122,
  OP_ROT: 123,
  OP_SWAP: 124,
  OP_TUCK: 125,
  OP_CAT: 126,
  OP_SUBSTR: 127,
  OP_LEFT: 128,
  OP_RIGHT: 129,
  OP_SIZE: 130,
  OP_INVERT: 131,
  OP_AND: 132,
  OP_OR: 133,
  OP_XOR: 134,
  OP_EQUAL: 135,
  OP_EQUALVERIFY: 136,
  OP_RESERVED1: 137,
  OP_RESERVED2: 138,
  OP_1ADD: 139,
  OP_1SUB: 140,
  OP_2MUL: 141,
  OP_2DIV: 142,
  OP_NEGATE: 143,
  OP_ABS: 144,
  OP_NOT: 145,
  OP_0NOTEQUAL: 146,
  OP_ADD: 147,
  OP_SUB: 148,
  OP_MUL: 149,
  OP_DIV: 150,
  OP_MOD: 151,
  OP_LSHIFT: 152,
  OP_RSHIFT: 153,
  OP_BOOLAND: 154,
  OP_BOOLOR: 155,
  OP_NUMEQUAL: 156,
  OP_NUMEQUALVERIFY: 157,
  OP_NUMNOTEQUAL: 158,
  OP_LESSTHAN: 159,
  OP_GREATERTHAN: 160,
  OP_LESSTHANOREQUAL: 161,
  OP_GREATERTHANOREQUAL: 162,
  OP_MIN: 163,
  OP_MAX: 164,
  OP_WITHIN: 165,
  OP_RIPEMD160: 166,
  OP_SHA1: 167,
  OP_SHA256: 168,
  OP_HASH160: 169,
  OP_HASH256: 170,
  OP_CODESEPARATOR: 171,
  OP_CHECKSIG: 172,
  OP_CHECKSIGVERIFY: 173,
  OP_CHECKMULTISIG: 174,
  OP_CHECKMULTISIGVERIFY: 175,
  OP_NOP1: 176,
  OP_NOP2: 177,
  OP_CHECKLOCKTIMEVERIFY: 177,
  OP_CLTV: 177,
  OP_NOP3: 178,
  OP_CHECKSEQUENCEVERIFY: 178,
  OP_CSV: 178,
  OP_NOP4: 179,
  OP_NOP5: 180,
  OP_NOP6: 181,
  OP_NOP7: 182,
  OP_NOP8: 183,
  OP_NOP9: 184,
  OP_NOP10: 185,
  OP_CHECKSIGADD: 186,
  OP_PUBKEYHASH: 253,
  OP_PUBKEY: 254,
  OP_INVALIDOPCODE: 255,
};
// add unused opcodes
for (let i = 187; i <= 255; i++) {
  opcodes[`OP_RETURN_${i}`] = i;
}

export { opcodes };

export type ScriptType = 'scriptpubkey'
  | 'scriptsig'
  | 'inner_witnessscript'
  | 'inner_redeemscript'
  | 'inner_simplicityscript'

export interface ScriptTemplate {
  type: string;
  label: string;
  tooltip?: string;
  faq?: string;
}

export type PostQuantumScheme = 'pqb-v1' | 'pqb' | 'qsb' | 'binohash' | 'pqsb';

export const ScriptTemplates: { [type: string]: (...args: any) => ScriptTemplate } = {
  liquid_peg_out: () => ({ type: 'liquid_peg_out', label: 'Liquid Peg Out' }),
  liquid_peg_out_emergency: () => ({ type: 'liquid_peg_out_emergency', label: 'Emergency Liquid Peg Out' }),
  ln_force_close: () => ({ type: 'ln_force_close', label: 'Lightning Force Close' }),
  ln_force_close_revoked: () => ({ type: 'ln_force_close_revoked', label: 'Revoked Lightning Force Close' }),
  ln_htlc: () => ({ type: 'ln_htlc', label: 'Lightning HTLC' }),
  ln_htlc_revoked: () => ({ type: 'ln_htlc_revoked', label: 'Revoked Lightning HTLC' }),
  ln_htlc_expired: () => ({ type: 'ln_htlc_expired', label: 'Expired Lightning HTLC' }),
  ln_anchor: () => ({ type: 'ln_anchor', label: 'Lightning Anchor' }),
  ln_anchor_swept: () => ({ type: 'ln_anchor_swept', label: 'Swept Lightning Anchor' }),
  multisig: (m: number, n: number) => ({ type: 'multisig', m, n, label: $localize`:@@address-label.multisig:Multisig ${m}:multisigM: of ${n}:multisigN:` }),
  anchor: () => ({ type: 'anchor', label: 'anchor' }),
  'pqb-v1': () => ({ type: 'pqb-v1', label: 'PQB v1', tooltip: $localize`:@@pqb.tooltip:Post-Quantum Bitcoin lock (PQB v1)`, faq: 'what-is-a-post-quantum-output' }),
  pqb: () => ({ type: 'pqb', label: 'PQB', tooltip: $localize`:@@pqb.family.tooltip:Post-Quantum Bitcoin lock (PQB)`, faq: 'what-is-a-post-quantum-output' }),
  qsb: () => ({ type: 'qsb', label: 'QSB', tooltip: $localize`:@@qsb.tooltip:Quantum-Safe Bitcoin lock (QSB)`, faq: 'what-is-a-post-quantum-output' }),
  binohash: () => ({ type: 'binohash', label: 'Binohash', tooltip: $localize`:@@binohash.tooltip:Binohash post-quantum lock`, faq: 'what-is-a-post-quantum-output' }),
  pqsb: () => ({ type: 'pqsb', label: 'PQSB', tooltip: $localize`:@@pqsb.tooltip:Practical Quantum Safe Bitcoin lock (PQSB)`, faq: 'what-is-a-post-quantum-output' }),
};

export class ScriptInfo {
  type: ScriptType;
  taprootInfo?: ParsedTaproot;
  hex?: string;
  asm?: string;
  vinId?: string;
  template: ScriptTemplate;

  constructor(type: ScriptType, hex?: string, asm?: string, witness?: string[], taprootInfo?: ParsedTaproot, vinId?: string) {
    this.type = type;
    this.hex = hex;
    this.asm = asm;
    if (taprootInfo) {
      this.taprootInfo = taprootInfo;
    }
    if (vinId) {
      this.vinId = vinId;
    }
    if (this.asm) {
      this.template = detectScriptTemplate(this.type, this.asm, witness, this.hex);
    }
  }

  public clone(): ScriptInfo {
    const cloned = new ScriptInfo(this.type, this.hex, this.asm, undefined, this.taprootInfo, this.vinId);
    if (this.template) {
      cloned.template = this.template;
    }
    return cloned;
  }

  get key(): string {
    return this.type + (this.taprootInfo?.controlBlock || '');
  }
}

/** parses an inner_witnessscript + witness stack, and detects named script types */
export function detectScriptTemplate(type: ScriptType, script_asm: string, witness?: string[], script_hex?: string): ScriptTemplate | undefined {
  const scheme = (type === 'scriptpubkey' || type === 'inner_witnessscript' || type === 'inner_redeemscript')
    && postQuantumScheme(script_hex);
  if (scheme) {
    return ScriptTemplates[scheme]();
  }

  if (type === 'inner_witnessscript' && witness?.length) {
    if (script_asm.indexOf('OP_DEPTH OP_PUSHNUM_12 OP_EQUAL OP_IF OP_PUSHNUM_11') === 0 || script_asm.indexOf('OP_PUSHNUM_15 OP_CHECKMULTISIG OP_IFDUP OP_NOTIF OP_PUSHBYTES_2') === 1259) {
      if (witness.length > 11) {
        return ScriptTemplates.liquid_peg_out();
      } else {
        return ScriptTemplates.liquid_peg_out_emergency();
      }
    }

    const topElement = witness[witness.length - 2];
    if (/^OP_IF OP_PUSHBYTES_33 \w{66} OP_ELSE OP_PUSH(NUM_\d+|BYTES_(1 \w{2}|2 \w{4})) OP_CSV OP_DROP OP_PUSHBYTES_33 \w{66} OP_ENDIF OP_CHECKSIG$/.test(script_asm)) {
      // https://github.com/lightning/bolts/blob/master/03-transactions.md#commitment-transaction-outputs
      if (topElement === '01') {
        // top element is '01' to get in the revocation path
        return ScriptTemplates.ln_force_close_revoked();
      } else {
        // top element is '', this is a delayed to_local output
        return ScriptTemplates.ln_force_close();
      }
    } else if (
      /^OP_DUP OP_HASH160 OP_PUSHBYTES_20 \w{40} OP_EQUAL OP_IF OP_CHECKSIG OP_ELSE OP_PUSHBYTES_33 \w{66} OP_SWAP OP_SIZE OP_PUSHBYTES_1 20 OP_EQUAL OP_NOTIF OP_DROP OP_PUSHNUM_2 OP_SWAP OP_PUSHBYTES_33 \w{66} OP_PUSHNUM_2 OP_CHECKMULTISIG OP_ELSE OP_HASH160 OP_PUSHBYTES_20 \w{40} OP_EQUALVERIFY OP_CHECKSIG OP_ENDIF (OP_PUSHNUM_1 OP_CSV OP_DROP |)OP_ENDIF$/.test(script_asm) ||
      /^OP_DUP OP_HASH160 OP_PUSHBYTES_20 \w{40} OP_EQUAL OP_IF OP_CHECKSIG OP_ELSE OP_PUSHBYTES_33 \w{66} OP_SWAP OP_SIZE OP_PUSHBYTES_1 20 OP_EQUAL OP_IF OP_HASH160 OP_PUSHBYTES_20 \w{40} OP_EQUALVERIFY OP_PUSHNUM_2 OP_SWAP OP_PUSHBYTES_33 \w{66} OP_PUSHNUM_2 OP_CHECKMULTISIG OP_ELSE OP_DROP OP_PUSHBYTES_3 \w{6} OP_CLTV OP_DROP OP_CHECKSIG OP_ENDIF (OP_PUSHNUM_1 OP_CSV OP_DROP |)OP_ENDIF$/.test(script_asm)
    ) {
      // https://github.com/lightning/bolts/blob/master/03-transactions.md#offered-htlc-outputs
      // https://github.com/lightning/bolts/blob/master/03-transactions.md#received-htlc-outputs
      if (topElement.length === 66) {
        // top element is a public key
        return ScriptTemplates.ln_htlc_revoked();
      } else if (topElement) {
        // top element is a preimage
        return ScriptTemplates.ln_htlc();
      } else {
        // top element is '' to get in the expiry of the script
        return ScriptTemplates.ln_htlc_expired();
      }
    } else if (/^OP_PUSHBYTES_33 \w{66} OP_CHECKSIG OP_IFDUP OP_NOTIF OP_PUSHNUM_16 OP_CSV OP_ENDIF$/.test(script_asm)) {
      // https://github.com/lightning/bolts/blob/master/03-transactions.md#to_local_anchor-and-to_remote_anchor-output-option_anchors
      if (topElement) {
        // top element is a signature
        return ScriptTemplates.ln_anchor();
      } else {
        // top element is '', it has been swept after 16 blocks
        return ScriptTemplates.ln_anchor_swept();
      }
    }
  }

  const multisig = parseMultisigScript(script_asm);
  if (multisig) {
    return ScriptTemplates.multisig(multisig.m, multisig.n);
  }

  const tapscriptMultisig = parseTapscriptMultisig(script_asm);
  if (tapscriptMultisig) {
    return ScriptTemplates.multisig(tapscriptMultisig.m, tapscriptMultisig.n);
  }

  const tapscriptUnanimousMultisig = parseTapscriptUnanimousMultisig(script_asm);
  if (tapscriptUnanimousMultisig) {
    return ScriptTemplates.multisig(tapscriptUnanimousMultisig, tapscriptUnanimousMultisig);
  }

  return;
}

interface ParsedScriptOp {
  op: number;
  data: Uint8Array | null;
}

interface BinohashPoolSpan {
  start: number;
  end: number;
  dummyCount: number;
  hasInterleavedCommitments: boolean;
}

interface BinohashAnalysis {
  variant: 'pqb-v1' | 'pqb-pre-v1' | 'pqb' | 'qsb' | 'poc' | 'unknown';
  pools: BinohashPoolSpan[];
  checkmultisigIndices: number[];
}

interface PqsbRoundMatch {
  opIndex: number;
  size: number;
}

const PQB_V1_MASKED_SHA256 = 'f298beb86ad45a0c210e52a93bd1cf45d145899af88d8909f06840a60024d99b';
const PQB_VERSIONS: Record<string, 'pqb-v1' | 'pqb-pre-v1'> = {
  [PQB_V1_MASKED_SHA256]: 'pqb-v1',
  '865784170f34ad43f37fb9a7dbc6503dbec16acd9ad5c2d646a46bf1997aae69': 'pqb-pre-v1',
  '3fac9df42fc765b3b3bc220a520c1a5657f1143f51893edba6a01bfc63c79112': 'pqb-pre-v1',
};

const BINOHASH_MIN_POOL = 50;
const BINOHASH_MIN_COMMITMENTS = 8;
const BINOHASH_DUMMY_MIN_BYTES = 9;
const BINOHASH_DUMMY_MAX_BYTES = 12;
const BINOHASH_PUZZLE_REACH = 3;
const COMMITMENT_SIZE = 20;
const PQSB_ROUND_LENGTH = 14;
const PQSB_TAIL_RE = /78adabadad/i;
const PQSB_MIN_STRUCTURAL_BYTES = 1000;
const PQSB_MIN_PUSH20 = 20;

const PQ_HASH_OPS = new Set<number>([
  opcodes.OP_RIPEMD160,
  opcodes.OP_SHA1,
  opcodes.OP_SHA256,
  opcodes.OP_HASH160,
  opcodes.OP_HASH256,
]);

function parseScriptOps(bytes: Uint8Array): ParsedScriptOp[] {
  const ops: ParsedScriptOp[] = [];
  let i = 0;
  while (i < bytes.length) {
    const op = bytes[i++];
    if (op > opcodes.OP_0 && op <= opcodes.OP_PUSHDATA4) {
      let length = op;
      if (op === opcodes.OP_PUSHDATA1) {
        if (i + 1 > bytes.length) {
          break;
        }
        length = bytes[i];
        i += 1;
      } else if (op === opcodes.OP_PUSHDATA2) {
        if (i + 2 > bytes.length) {
          break;
        }
        length = bytes[i] | (bytes[i + 1] << 8);
        i += 2;
      } else if (op === opcodes.OP_PUSHDATA4) {
        if (i + 4 > bytes.length) {
          break;
        }
        length = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0;
        i += 4;
      }
      if (i + length > bytes.length) {
        break;
      }
      ops.push({ op, data: bytes.subarray(i, i + length) });
      i += length;
    } else {
      ops.push({ op, data: null });
    }
  }
  return ops;
}

function smallScriptNumber(op: ParsedScriptOp | undefined, maxPushBytes: number): number | null {
  if (!op) {
    return null;
  }
  if (!op.data && op.op >= opcodes.OP_1 && op.op <= opcodes.OP_16) {
    return op.op - opcodes.OP_1 + 1;
  }
  if (!op.data || op.data.length < 1 || op.data.length > maxPushBytes) {
    return null;
  }
  let value = 0;
  for (let i = 0; i < op.data.length; i++) {
    value |= op.data[i] << (8 * i);
  }
  return value;
}

function isDummySignature(op: ParsedScriptOp): boolean {
  const data = op.data;
  return !!data
    && data.length >= BINOHASH_DUMMY_MIN_BYTES
    && data.length <= BINOHASH_DUMMY_MAX_BYTES
    && data[0] === 0x30
    && data[1] === data.length - 3
    && data[2] === 0x02;
}

const isExactOp = (op: ParsedScriptOp | undefined, code: number): boolean => !!op && !op.data && op.op === code;

function maskedPqbSha256(bytes: Uint8Array): string {
  const masked = new Uint8Array(bytes);
  let i = 0;
  while (i < masked.length) {
    const op = masked[i++];
    if (op === 0 || op > opcodes.OP_PUSHDATA4) {
      continue;
    }
    let length = op;
    if (op === opcodes.OP_PUSHDATA1) {
      if (i + 1 > masked.length) {
        break;
      }
      length = masked[i];
      i += 1;
    } else if (op === opcodes.OP_PUSHDATA2) {
      if (i + 2 > masked.length) {
        break;
      }
      length = masked[i] | (masked[i + 1] << 8);
      i += 2;
    } else if (op === opcodes.OP_PUSHDATA4) {
      if (i + 4 > masked.length) {
        break;
      }
      length = (masked[i] | (masked[i + 1] << 8) | (masked[i + 2] << 16) | (masked[i + 3] << 24)) >>> 0;
      i += 4;
    }
    if (length === COMMITMENT_SIZE) {
      masked.fill(0, i, Math.min(i + COMMITMENT_SIZE, masked.length));
    }
    i += length;
  }
  return bytesToHex(hash(masked));
}

/** detects a fireblocks-labs/pqb v1 lock: a 4,696-byte script whose sha256, with every 20-byte push (the seed-derived hashes) zeroed, matches PQB v1 */
export function isPqbV1Script(hex: string | undefined): boolean {
  if (hex?.length !== 9392) {
    return false;
  }
  return maskedPqbSha256(hexToBytes(hex)) === PQB_V1_MASKED_SHA256;
}

function analyzeBinohashOps(bytes: Uint8Array, ops: ParsedScriptOp[]): BinohashAnalysis | null {
  // 1. Nonce pools: runs of minimal DER dummy signatures (may interleave with 20-byte commitments or OP_1)
  const pools: BinohashPoolSpan[] = [];
  let runStart = -1;
  let runEnd = -1;
  let dummyCount = 0;
  let hasInterleavedCommitments = false;
  let sawCommitmentAfterDummy = false;

  const flushRun = (): void => {
    if (dummyCount >= BINOHASH_MIN_POOL / 2) {
      pools.push({ start: runStart, end: runEnd, dummyCount, hasInterleavedCommitments });
    }
    runStart = -1;
    runEnd = -1;
    dummyCount = 0;
    hasInterleavedCommitments = false;
    sawCommitmentAfterDummy = false;
  };

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (isDummySignature(op)) {
      if (runStart === -1) {
        runStart = i;
      }
      if (sawCommitmentAfterDummy) {
        hasInterleavedCommitments = true;
      }
      dummyCount++;
      runEnd = i + 1;
    } else if (op.data?.length === COMMITMENT_SIZE || isExactOp(op, opcodes.OP_1)) {
      if (dummyCount > 0 && op.data?.length === COMMITMENT_SIZE) {
        sawCommitmentAfterDummy = true;
        runEnd = i + 1;
      }
    } else {
      flushRun();
    }
  }
  flushRun();

  const poolTotal = pools.reduce((sum, pool) => sum + pool.dummyCount, 0);
  if (poolTotal < BINOHASH_MIN_POOL) {
    return null;
  }

  // 2. Digest rounds, 3. Hash commitments, 4. Puzzle
  const checkmultisigIndices: number[] = [];
  let commitments = 0;
  let sha1Commitments = 0;
  let hashToSig = false;
  let sizePuzzle = false;

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (isExactOp(op, opcodes.OP_CHECKMULTISIG) || isExactOp(op, opcodes.OP_CHECKMULTISIGVERIFY)) {
      const count = smallScriptNumber(ops[i - 1], 1);
      if (count !== null && count >= 2) {
        checkmultisigIndices.push(i);
      }
    }
    if (!op.data && PQ_HASH_OPS.has(op.op)) {
      if (isExactOp(ops[i + 1], opcodes.OP_EQUALVERIFY)) {
        commitments++;
        if (op.op === opcodes.OP_SHA1) {
          sha1Commitments++;
        }
      }
      if (!hashToSig) {
        for (let k = 1; k <= BINOHASH_PUZZLE_REACH && i + k < ops.length; k++) {
          if (isExactOp(ops[i + k], opcodes.OP_CHECKSIG) || isExactOp(ops[i + k], opcodes.OP_CHECKSIGVERIFY)) {
            hashToSig = true;
            break;
          }
        }
      }
    }
    if (!sizePuzzle && isExactOp(op, opcodes.OP_SIZE) && !!ops[i + 1]?.data && isExactOp(ops[i + 2], opcodes.OP_EQUALVERIFY)) {
      sizePuzzle = true;
    }
  }

  if (!checkmultisigIndices.length || commitments < BINOHASH_MIN_COMMITMENTS || !(hashToSig || sizePuzzle)) {
    return null;
  }

  let variant: BinohashAnalysis['variant'] = 'unknown';
  if (
    ops[0]?.data
    && isExactOp(ops[1], opcodes.OP_OVER)
    && isExactOp(ops[2], opcodes.OP_CHECKSIGVERIFY)
    && !ops[3]?.data && PQ_HASH_OPS.has(ops[3]?.op ?? -1)
    && isExactOp(ops[4], opcodes.OP_SWAP)
    && isExactOp(ops[5], opcodes.OP_CHECKSIGVERIFY)
  ) {
    variant = 'qsb';
  } else if (isExactOp(ops[0], opcodes.OP_DEPTH) && isExactOp(ops[2], opcodes.OP_EQUALVERIFY)) {
    if (hashToSig && sha1Commitments > 0) {
      variant = PQB_VERSIONS[maskedPqbSha256(bytes)] ?? 'pqb';
    } else if (sizePuzzle && !hashToSig) {
      variant = 'poc';
    }
  }

  return { variant, pools, checkmultisigIndices };
}

function findPqsbRounds(ops: ParsedScriptOp[]): PqsbRoundMatch[] {
  const rounds: PqsbRoundMatch[] = [];
  for (let i = 0; i + PQSB_ROUND_LENGTH <= ops.length;) {
    const size = smallScriptNumber(ops[i + 7], 2);
    if (
      isExactOp(ops[i], opcodes.OP_OVER)
      && smallScriptNumber(ops[i + 1], 2) !== null
      && isExactOp(ops[i + 2], opcodes.OP_PICK)
      && isExactOp(ops[i + 3], opcodes.OP_CHECKSIGVERIFY)
      && smallScriptNumber(ops[i + 4], 2) !== null
      && isExactOp(ops[i + 5], opcodes.OP_PICK)
      && isExactOp(ops[i + 6], opcodes.OP_SIZE)
      && size !== null
      && isExactOp(ops[i + 8], opcodes.OP_EQUALVERIFY)
      && isExactOp(ops[i + 9], opcodes.OP_OVER)
      && isExactOp(ops[i + 10], opcodes.OP_CHECKSIGVERIFY)
      && isExactOp(ops[i + 11], opcodes.OP_CODESEPARATOR)
      && isExactOp(ops[i + 12], opcodes.OP_CHECKSIGVERIFY)
      && isExactOp(ops[i + 13], opcodes.OP_CHECKSIGVERIFY)
    ) {
      rounds.push({ opIndex: i, size });
      i += PQSB_ROUND_LENGTH;
    } else {
      i += 1;
    }
  }
  return rounds;
}

function findPqsbLegacyOpeningRound(ops: ParsedScriptOp[]): PqsbRoundMatch | null {
  for (let i = 0; i + 15 <= ops.length; i++) {
    const size = smallScriptNumber(ops[i + 6], 2);
    if (
      smallScriptNumber(ops[i], 2) !== null
      && isExactOp(ops[i + 1], opcodes.OP_PICK)
      && isExactOp(ops[i + 2], opcodes.OP_OVER)
      && isExactOp(ops[i + 3], opcodes.OP_CHECKSIGVERIFY)
      && isExactOp(ops[i + 4], opcodes.OP_OVER)
      && isExactOp(ops[i + 5], opcodes.OP_SIZE)
      && size !== null
      && isExactOp(ops[i + 7], opcodes.OP_EQUALVERIFY)
      && smallScriptNumber(ops[i + 8], 2) !== null
      && isExactOp(ops[i + 9], opcodes.OP_PICK)
      && isExactOp(ops[i + 10], opcodes.OP_CHECKSIGVERIFY)
      && isExactOp(ops[i + 11], opcodes.OP_CODESEPARATOR)
      && isExactOp(ops[i + 12], opcodes.OP_CHECKSIGVERIFY)
      && isExactOp(ops[i + 13], opcodes.OP_2DUP)
      && isExactOp(ops[i + 14], opcodes.OP_CHECKSIGVERIFY)
    ) {
      return { opIndex: i, size };
    }
  }
  return null;
}

function findPqsbClosingRounds(ops: ParsedScriptOp[]): number[] {
  const rounds: number[] = [];
  for (let i = 0; i + 11 <= ops.length;) {
    if (
      isExactOp(ops[i], opcodes.OP_CODESEPARATOR)
      && smallScriptNumber(ops[i + 1], 2) !== null && isExactOp(ops[i + 2], opcodes.OP_ROLL)
      && smallScriptNumber(ops[i + 3], 2) !== null && isExactOp(ops[i + 4], opcodes.OP_ROLL)
      && smallScriptNumber(ops[i + 5], 2) !== null && isExactOp(ops[i + 6], opcodes.OP_ROLL)
      && smallScriptNumber(ops[i + 7], 2) !== null && isExactOp(ops[i + 8], opcodes.OP_ROLL)
      && isExactOp(ops[i + 9], opcodes.OP_CHECKSIGVERIFY)
      && (isExactOp(ops[i + 10], opcodes.OP_CHECKSIGVERIFY) || isExactOp(ops[i + 10], opcodes.OP_CHECKSIG))
    ) {
      rounds.push(i);
      i += 11;
    } else {
      i += 1;
    }
  }
  return rounds;
}

function isStructuralPqsbOps(bytes: Uint8Array, ops: ParsedScriptOp[]): boolean {
  if (bytes.length < PQSB_MIN_STRUCTURAL_BYTES) {
    return false;
  }
  let push20Count = 0;
  let hasCodeSeparator = false;
  let hasSizeCheck = false;
  let hasSigVerify = false;
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i];
    if (op.data?.length === COMMITMENT_SIZE) {
      push20Count++;
    } else if (!op.data) {
      if (op.op === opcodes.OP_CODESEPARATOR) {
        hasCodeSeparator = true;
      } else if (op.op === opcodes.OP_CHECKSIGVERIFY || op.op === opcodes.OP_CHECKMULTISIGVERIFY) {
        hasSigVerify = true;
      } else if (op.op === opcodes.OP_SIZE && smallScriptNumber(ops[i + 1], 2) !== null && isExactOp(ops[i + 2], opcodes.OP_EQUALVERIFY)) {
        hasSizeCheck = true;
      }
    }
  }
  return push20Count >= PQSB_MIN_PUSH20 && hasCodeSeparator && hasSizeCheck && hasSigVerify;
}

/** the number of commitments a SegWit PQSB script opens with, or 0 when it opens with fewer than a pool of them */
function pqsbLeadingCommitments(ops: ParsedScriptOp[]): number {
  // most PQSB scripts commit to 20-byte hashes; some commit to 32-byte ones
  const commitmentSize = ops[0]?.data?.length === 32 ? 32 : COMMITMENT_SIZE;
  let count = 0;
  while (ops[count]?.data?.length === commitmentSize) {
    count++;
  }
  return count >= PQSB_MIN_PUSH20 ? count : 0;
}

/** the post-quantum lock scheme a script follows (Binohash family or PQSB), if any */
export function postQuantumScheme(hex: string | undefined): PostQuantumScheme | undefined {
  if (!hex || hex.length < PQSB_ROUND_LENGTH * 2 || hex.length % 2 !== 0 || hex.startsWith('6a')) {
    return undefined;
  }
  const maybeBinohash = hex.length >= BINOHASH_MIN_POOL * BINOHASH_DUMMY_MIN_BYTES * 2;
  const hasRoundTail = PQSB_TAIL_RE.test(hex);
  const maybeStructuralPqsb = hex.length >= PQSB_MIN_STRUCTURAL_BYTES * 2;
  if (!maybeBinohash && !hasRoundTail && !maybeStructuralPqsb) {
    return undefined;
  }
  const bytes = hexToBytes(hex);
  const ops = parseScriptOps(bytes);

  const binohash = maybeBinohash ? analyzeBinohashOps(bytes, ops) : null;
  if (binohash) {
    if (binohash.variant === 'pqb-v1') {
      return 'pqb-v1';
    }
    if (binohash.variant === 'qsb') {
      return 'qsb';
    }
    if (binohash.variant === 'pqb-pre-v1' || binohash.variant === 'pqb') {
      return 'pqb';
    }
    // PQSB bare/legacy locks combine Binohash pools with OP_CODESEPARATOR + OP_SIZE signature-length checks
    if ((hasRoundTail && findPqsbRounds(ops).length > 0) || (maybeStructuralPqsb && isStructuralPqsbOps(bytes, ops))) {
      return 'pqsb';
    }
    return 'binohash';
  }

  if ((hasRoundTail && findPqsbRounds(ops).length > 0) || (maybeStructuralPqsb && isStructuralPqsbOps(bytes, ops))) {
    return 'pqsb';
  }
  return undefined;
}

export function extractLastPushHex(scriptHex: string | undefined): string | undefined {
  if (!scriptHex || scriptHex.length < 2 || scriptHex.length % 2 !== 0) {
    return undefined;
  }
  const ops = parseScriptOps(hexToBytes(scriptHex));
  const last = ops[ops.length - 1];
  return last?.data ? bytesToHex(last.data) : undefined;
}

export function extractInputWitnessScriptHex(vin: {
  prevout?: { scriptpubkey_type?: string } | null;
  witness?: string[];
  scriptsig?: string;
}): string | undefined {
  const prevType = vin.prevout?.scriptpubkey_type;
  if (!vin.witness?.length) {
    return undefined;
  }
  if (prevType === 'v0_p2wsh') {
    return vin.witness[vin.witness.length - 1];
  }
  if (prevType === 'p2sh' && vin.scriptsig?.startsWith('220020')) {
    return vin.witness[vin.witness.length - 1];
  }
  if (prevType === 'v1_p2tr' && vin.witness.length >= 2) {
    let end = vin.witness.length;
    if (vin.witness[end - 1]?.startsWith('50')) {
      end--;
    }
    if (end >= 2) {
      const controlBlock = vin.witness[end - 1];
      if (controlBlock?.length >= 66 && (parseInt(controlBlock.slice(0, 2), 16) & 0xfe) === 0xc0) {
        return vin.witness[end - 2];
      }
    }
  }
  return undefined;
}

export function isPostQuantumInput(vin: {
  prevout?: { scriptpubkey?: string; scriptpubkey_type?: string } | null;
  witness?: string[];
  scriptsig?: string;
}): boolean {
  const prevType = vin.prevout?.scriptpubkey_type;
  if (prevType !== 'op_return' && postQuantumScheme(vin.prevout?.scriptpubkey)) {
    return true;
  }
  const witnessScript = extractInputWitnessScriptHex(vin);
  if (witnessScript && postQuantumScheme(witnessScript)) {
    return true;
  }
  if (prevType === 'p2sh' && !vin.witness?.length) {
    const redeemScript = extractLastPushHex(vin.scriptsig);
    if (redeemScript && postQuantumScheme(redeemScript)) {
      return true;
    }
  }
  return false;
}

/** the plain sha256 of a script: its Esplora/Electrum script hash */
export function scriptHash(hex: string): string {
  return bytesToHex(hash(hexToBytes(hex)));
}

/** labels for the sections of a PQB v1 lock, keyed by ASM instruction index */
export function pqbLockMarkers(): Record<number, string> {
  return {
    0: $localize`:@@pqb.lock.depth-guard:Depth guard`,
    3: $localize`:@@pqb.lock.ecdsa-cosignature:ECDSA co-signature`,
    5: $localize`:@@pqb.lock.owner-pubkey-hash:Owner's public key hash`,
    8: $localize`:@@pqb.lock.pinning:Pinning`,
    34: $localize`:@@pqb.lock.shared-table:Shared table (109 entries)`,
    253: $localize`:@@pqb.lock.round-1:Round 1`,
    378: $localize`:@@pqb.lock.round-2:Round 2`,
  };
}

/** labels for the identifiable sections of any supported post-quantum lock, keyed by ASM instruction index */
export function postQuantumLockMarkers(hex: string | undefined): Record<number, string> | null {
  if (!hex || hex.length < PQSB_ROUND_LENGTH * 2 || hex.length % 2 !== 0 || hex.startsWith('6a')) {
    return null;
  }
  if (isPqbV1Script(hex)) {
    return pqbLockMarkers();
  }
  const maybeBinohash = hex.length >= BINOHASH_MIN_POOL * BINOHASH_DUMMY_MIN_BYTES * 2;
  const hasRoundTail = PQSB_TAIL_RE.test(hex);
  const maybeStructuralPqsb = hex.length >= PQSB_MIN_STRUCTURAL_BYTES * 2;
  if (!maybeBinohash && !hasRoundTail && !maybeStructuralPqsb) {
    return null;
  }
  const bytes = hexToBytes(hex);
  const ops = parseScriptOps(bytes);
  const binohash = maybeBinohash ? analyzeBinohashOps(bytes, ops) : null;
  const pqsbRounds = hasRoundTail ? findPqsbRounds(ops) : [];
  const structuralPqsb = maybeStructuralPqsb && isStructuralPqsbOps(bytes, ops);
  if (!binohash && !pqsbRounds.length && !structuralPqsb) {
    return null;
  }

  const markers: Record<number, string> = {};
  // a Binohash-family script that also passes the PQSB checks is Legacy PQSB: name its parts as Espresso's docs do.
  // QSB and PQB variants are named first, as in postQuantumScheme, so they keep their own labels.
  const pqsbLegacy = !!binohash && (binohash.variant === 'poc' || binohash.variant === 'unknown')
    && (pqsbRounds.length > 0 || structuralPqsb);

  if (binohash) {
    if (isExactOp(ops[0], opcodes.OP_DEPTH) && isExactOp(ops[2], opcodes.OP_EQUALVERIFY)) {
      markers[0] = pqsbLegacy
        ? $localize`:@@pq.lock.pqsb-scriptsig-count:ScriptSig item count`
        : $localize`:@@pqb.lock.depth-guard:Depth guard`;
      if (
        isExactOp(ops[3], opcodes.OP_DUP)
        && isExactOp(ops[4], opcodes.OP_HASH160)
        && ops[5]?.data?.length === COMMITMENT_SIZE
        && isExactOp(ops[6], opcodes.OP_EQUALVERIFY)
        && isExactOp(ops[7], opcodes.OP_CHECKSIGVERIFY)
      ) {
        markers[3] = pqsbLegacy
          ? $localize`:@@pq.lock.pqsb-cosignature:Co-signature`
          : $localize`:@@pqb.lock.ecdsa-cosignature:ECDSA co-signature`;
        markers[5] = $localize`:@@pqb.lock.owner-pubkey-hash:Owner's public key hash`;
        if (isExactOp(ops[8], opcodes.OP_2DUP) && isExactOp(ops[9], opcodes.OP_CHECKSIGVERIFY)) {
          markers[8] = $localize`:@@pqb.lock.pinning:Pinning`;
        }
      } else if (ops[3]?.data?.length === 33 && isExactOp(ops[4], opcodes.OP_CHECKSIGVERIFY)) {
        markers[3] = pqsbLegacy
          ? $localize`:@@pq.lock.pqsb-cosignature:Co-signature`
          : $localize`:@@pqb.lock.ecdsa-cosignature:ECDSA co-signature`;
      }
    } else if (binohash.variant === 'qsb') {
      markers[0] = $localize`:@@pqb.lock.pinning:Pinning`;
    }

    const multiPool = binohash.pools.length > 1;
    binohash.pools.forEach((pool, idx) => {
      if (!pool.hasInterleavedCommitments) {
        let commitStart = pool.start;
        while (commitStart > 0 && ops[commitStart - 1]?.data?.length === COMMITMENT_SIZE) {
          commitStart--;
        }
        const commitCount = pool.start - commitStart;
        if (commitCount >= BINOHASH_MIN_POOL / 2) {
          markers[commitStart] ??= pqsbLegacy
            ? $localize`:@@pq.lock.pqsb-table-commitments:Component ${idx + 1}:componentNumber: table commitments (${commitCount}:entryCount: entries)`
            : multiPool
              ? $localize`:@@pq.lock.commitment-table-numbered:Commitment table ${idx + 1}:poolNumber: (${commitCount}:entryCount: entries)`
              : $localize`:@@pq.lock.commitment-table:Commitment table (${commitCount}:entryCount: entries)`;
        }
        markers[pool.start] ??= pqsbLegacy
          ? $localize`:@@pq.lock.pqsb-table-dummies:Component ${idx + 1}:componentNumber: dummy signatures (${pool.dummyCount}:entryCount: entries)`
          : multiPool
            ? $localize`:@@pq.lock.nonce-pool-numbered:Nonce pool ${idx + 1}:poolNumber: (${pool.dummyCount}:entryCount: entries)`
            : $localize`:@@pq.lock.nonce-pool:Nonce pool (${pool.dummyCount}:entryCount: entries)`;
      } else {
        const tableStart = pool.start > 0 && isExactOp(ops[pool.start - 1], opcodes.OP_1) ? pool.start - 1 : pool.start;
        let commitEnd = tableStart;
        if (commitEnd > 1 && smallScriptNumber(ops[commitEnd - 1], 2) !== null && ops[commitEnd - 2]?.data?.length === COMMITMENT_SIZE) {
          commitEnd--;
        }
        let commitStart = commitEnd;
        while (commitStart > 0 && ops[commitStart - 1]?.data?.length === COMMITMENT_SIZE) {
          commitStart--;
        }
        const commitCount = commitEnd - commitStart;
        if (commitCount >= BINOHASH_MIN_POOL / 2) {
          markers[commitStart] ??= pqsbLegacy
            ? $localize`:@@pq.lock.pqsb-subset-scalars:Scalar commitments of components 1 to ${binohash.checkmultisigIndices.length}:lastComponent: (${commitCount}:entryCount: entries)`
            : multiPool
              ? $localize`:@@pq.lock.commitment-table-numbered:Commitment table ${idx + 1}:poolNumber: (${commitCount}:entryCount: entries)`
              : $localize`:@@pq.lock.commitment-table:Commitment table (${commitCount}:entryCount: entries)`;
        }
        markers[tableStart] ??= pqsbLegacy
          ? multiPool
            ? $localize`:@@pq.lock.pqsb-table-numbered:Table ${idx + 1}:tableNumber: (${pool.dummyCount}:entryCount: entries)`
            : $localize`:@@pq.lock.pqsb-list:List (${pool.dummyCount}:entryCount: entries)`
          : multiPool
            ? $localize`:@@pq.lock.nonce-pool-numbered:Nonce pool ${idx + 1}:poolNumber: (${pool.dummyCount}:entryCount: entries)`
            : $localize`:@@pq.lock.shared-table-entries:Shared table (${pool.dummyCount}:entryCount: entries)`;
      }
    });

    let prevCms = -1;
    binohash.checkmultisigIndices.forEach((cmsIndex, idx) => {
      let roundStart = -1;
      for (const pool of binohash.pools) {
        if (pool.end <= cmsIndex && pool.end > prevCms) {
          roundStart = pool.end;
        }
      }
      if (roundStart === -1 && prevCms >= 0) {
        roundStart = prevCms + 1;
      }
      if (roundStart >= 0 && roundStart < cmsIndex) {
        markers[roundStart] ??= pqsbLegacy
          ? $localize`:@@pq.lock.pqsb-list-check:Component ${idx + 1}:componentNumber: list check`
          : $localize`:@@pq.lock.round:Round ${idx + 1}:roundNumber:`;
      }
      prevCms = cmsIndex;
    });
  }

  if (pqsbRounds.length || structuralPqsb) {
    if (!binohash) {
      const leadingCommitments = pqsbLeadingCommitments(ops);
      if (leadingCommitments) {
        markers[0] ??= $localize`:@@pq.lock.pqsb-commitments:Commitments (${leadingCommitments}:entryCount: entries)`;
      }
    }
    pqsbRounds.forEach((round, idx) => {
      markers[round.opIndex] ??= binohash
        ? $localize`:@@pq.lock.pqsb-component:Component ${idx}:componentNumber: (T of ${round.size}:size: bytes)`
        : $localize`:@@pq.lock.pqsb-position:Position ${idx + 1}:positionNumber: (T of ${round.size}:size: bytes)`;
    });
    const openingRound = findPqsbLegacyOpeningRound(ops);
    if (openingRound) {
      markers[openingRound.opIndex] ??= $localize`:@@pq.lock.pqsb-component:Component ${0}:componentNumber: (T of ${openingRound.size}:size: bytes)`;
      let pinningCommitments = 0;
      while (ops[openingRound.opIndex + 15 + pinningCommitments]?.data?.length === COMMITMENT_SIZE) {
        pinningCommitments++;
      }
      if (pinningCommitments >= 10) {
        markers[openingRound.opIndex + 15] ??= $localize`:@@pq.lock.pqsb-component-0-scalars:Component 0 scalar commitments (${pinningCommitments}:entryCount: entries)`;
      }
    }
    const closingRounds = findPqsbClosingRounds(ops);
    closingRounds.forEach((opIndex, idx) => {
      markers[opIndex] ??= $localize`:@@pq.lock.pqsb-second-check:Component ${idx + 1}:componentNumber: second check`;
    });
    if (
      ops.length >= 2
      && ops[ops.length - 2]?.data?.length === 33
      && isExactOp(ops[ops.length - 1], opcodes.OP_CHECKSIG)
    ) {
      markers[ops.length - 2] ??= $localize`:@@pq.lock.pqsb-ordinary-key:Ordinary key check`;
    }
  }

  return Object.keys(markers).length ? markers : null;
}

/** labels for the items of a PQB v1 ScriptSig, keyed by ASM instruction index */
export function pqbUnlockMarkers(): Record<number, string> {
  return {
    0: $localize`:@@pqb.unlock.round-1-puzzle-key:Round 1 puzzle key`,
    1: $localize`:@@pqb.unlock.round-1-recovered-keys:Round 1 recovered keys`,
    9: $localize`:@@pqb.unlock.round-2-puzzle-key:Round 2 puzzle key`,
    10: $localize`:@@pqb.unlock.round-2-recovered-keys:Round 2 recovered keys`,
    19: $localize`:@@pqb.unlock.round-2-secrets:Round 2 revealed secrets`,
    28: $localize`:@@pqb.unlock.round-1-secrets:Round 1 revealed secrets`,
    36: $localize`:@@pqb.unlock.round-2-indices:Round 2 selection indices (stack positions)`,
    45: $localize`:@@pqb.unlock.round-1-indices:Round 1 selection indices (stack positions)`,
    53: $localize`:@@pqb.unlock.round-1-menu-secret:Round 1 menu secret (not the owner's signature)`,
    54: $localize`:@@pqb.unlock.round-1-menu-index:Round 1 menu index`,
    55: $localize`:@@pqb.unlock.round-2-menu-secret:Round 2 menu secret (not the owner's signature)`,
    56: $localize`:@@pqb.unlock.round-2-menu-index:Round 2 menu index`,
    57: $localize`:@@pqb.unlock.pinning-menu-index:Pinning menu index`,
    58: $localize`:@@pqb.unlock.pinning-menu-secret:Pinning menu secret (not the owner's signature)`,
    59: $localize`:@@pqb.unlock.pinning-puzzle-key:Pinning puzzle key`,
    60: $localize`:@@pqb.unlock.owner-signature:Owner's ECDSA signature`,
    61: $localize`:@@pqb.unlock.owner-pubkey:Owner's public key`,
  };
}

/** the 62 ASM instructions of a complete PQB v1 ScriptSig (every one a push with its data), or null */
export function pqbUnlockItems(scriptsigAsm: string): string[] | null {
  if (!scriptsigAsm) {
    return null;
  }
  const items = scriptsigAsm.split('OP_').map(instruction => instruction.trim()).filter(instruction => instruction !== '');
  if (items.length !== 62 || !items.every(item => /^(0|PUSHNUM_([1-9]|1[0-6]|NEG1)|(PUSHBYTES_\d+|PUSHDATA[124]) [0-9a-f]+)$/.test(item))) {
    return null;
  }
  return items;
}

const QSB_PUBKEY_RE = /^PUSHBYTES_33 0[23][0-9a-f]{64}$/;
const QSB_SECRET_RE = /^PUSHBYTES_20 [0-9a-f]{40}$/;
const QSB_SMALL_INT_RE = /^(0|PUSHNUM_([1-9]|1[0-6])|PUSHBYTES_[12] [0-9a-f]{2,4})$/;

/** labels for the items of a QSB ScriptSig, keyed by ASM instruction index */
export function qsbUnlockMarkers(scriptsigAsm: string | undefined): Record<number, string> | null {
  if (!scriptsigAsm) {
    return null;
  }
  const items = scriptsigAsm.split('OP_').map(instruction => instruction.trim()).filter(instruction => instruction !== '');
  if (items.length < 10) {
    return null;
  }
  const bodyEnd = items.length - 2;
  if (!QSB_PUBKEY_RE.test(items[bodyEnd]) || !QSB_PUBKEY_RE.test(items[bodyEnd + 1])) {
    return null;
  }

  const rounds: { keysStart: number; puzzleKey: number; secretsStart: number; indicesStart: number }[] = [];
  let i = 0;
  while (i < bodyEnd) {
    const keysStart = i;
    while (i < bodyEnd && QSB_PUBKEY_RE.test(items[i])) {
      i++;
    }
    const keyCount = i - keysStart;
    const secretsStart = i;
    while (i < bodyEnd && QSB_SECRET_RE.test(items[i])) {
      i++;
    }
    const secretCount = i - secretsStart;
    const indicesStart = i;
    while (i < bodyEnd && QSB_SMALL_INT_RE.test(items[i])) {
      i++;
    }
    const indexCount = i - indicesStart;
    if (keyCount < 3 || secretCount < 1 || indexCount < 2) {
      return null;
    }
    rounds.push({ keysStart, puzzleKey: secretsStart - 1, secretsStart, indicesStart });
  }
  if (!rounds.length) {
    return null;
  }

  const markers: Record<number, string> = {};
  const totalRounds = rounds.length;
  rounds.forEach((round, idx) => {
    // Bottom of the ScriptSig stack is consumed by the last round; top is Round 1
    const roundNumber = totalRounds - idx;
    markers[round.keysStart] = $localize`:@@qsb.unlock.round-recovered-keys:Round ${roundNumber}:roundNumber: recovered keys`;
    markers[round.puzzleKey] = $localize`:@@qsb.unlock.round-puzzle-key:Round ${roundNumber}:roundNumber: puzzle key`;
    markers[round.secretsStart] = $localize`:@@qsb.unlock.round-secrets:Round ${roundNumber}:roundNumber: revealed secrets`;
    markers[round.indicesStart] = $localize`:@@qsb.unlock.round-indices:Round ${roundNumber}:roundNumber: selection indices (stack positions)`;
  });
  markers[bodyEnd] = $localize`:@@qsb.unlock.pinning-puzzle-key:Pinning puzzle key`;
  markers[bodyEnd + 1] = $localize`:@@qsb.unlock.pinning-recovered-key:Pinning recovered key`;
  return markers;
}

const PQSB_VALID_SIGHASH = new Set(['01', '02', '03', '81', '82', '83']);
const PQSB_COMPRESSED_PUBKEY_RE = /^0[23][0-9a-f]{64}$/i;
const PQSB_SECRET_ITEM_RE = /^PUSHBYTES_(20|32) [0-9a-f]{40,64}$/;

function parseCanonicalDERSigRLength(hex: string | undefined): number | null {
  if (!hex || hex.length < 18 || hex.length % 2 !== 0 || !hex.startsWith('30') || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  if (!PQSB_VALID_SIGHASH.has(hex.slice(-2).toLowerCase())) {
    return null;
  }
  const compoundLength = parseInt(hex.slice(2, 4), 16);
  if (hex.length !== (compoundLength * 2) + 6 || hex.slice(4, 6) !== '02') {
    return null;
  }
  const rLength = parseInt(hex.slice(6, 8), 16);
  if (rLength < 1 || hex.length < (rLength * 2) + 10) {
    return null;
  }
  const sOffset = 8 + (rLength * 2);
  if (hex.slice(sOffset, sOffset + 2) !== '02') {
    return null;
  }
  const sLength = parseInt(hex.slice(sOffset + 2, sOffset + 4), 16);
  if (sLength < 1 || hex.length !== ((rLength + sLength) * 2) + 14) {
    return null;
  }
  return rLength;
}

/** true when hex is a canonical DER signature using a short nonce (e.g. PQSB k = 1/2 with 21-byte r) */
export function isShortNonceDERSig(hex: string | undefined): boolean {
  const rLength = parseCanonicalDERSigRLength(hex);
  return rLength !== null && rLength <= 24;
}

function isStandardDERSig(hex: string | undefined): boolean {
  const rLength = parseCanonicalDERSigRLength(hex);
  return rLength !== null && rLength > 24;
}

function extractAsmPushHex(item: string | undefined): string | undefined {
  if (!item) {
    return undefined;
  }
  const match = item.match(/^(?:PUSHBYTES_\d+|PUSHDATA[124]) ([0-9a-f]+)$/i);
  return match?.[1];
}

/** labels for the ScriptSig of a spend of Espresso's earlier public-scalars Legacy PQSB lock, keyed by ASM instruction
 * index: bottom first, for subset components 2 then 1, signature T, keys A and B, the dummy keys, the table openings
 * and the table indices; then component 0's T, A and B on top. The scalars are public, so no opening S is pushed, and
 * there is no co-signature. */
function pqsbPublicScalarsUnlockMarkers(items: string[]): Record<number, string> | null {
  const topStart = items.length - 3;
  if (
    topStart < 1
    || !isShortNonceDERSig(extractAsmPushHex(items[topStart]))
    || !QSB_PUBKEY_RE.test(items[topStart + 1])
    || !QSB_PUBKEY_RE.test(items[topStart + 2])
  ) {
    return null;
  }
  const groups: { start: number; keysStart: number; openingsStart: number; indicesStart: number; entries: number }[] = [];
  let i = 0;
  while (i < topStart) {
    const start = i;
    if (!isShortNonceDERSig(extractAsmPushHex(items[i]))) {
      return null;
    }
    i++;
    const keysStart = i;
    while (i < topStart && QSB_PUBKEY_RE.test(items[i])) {
      i++;
    }
    const keyCount = i - keysStart;
    const openingsStart = i;
    while (i < topStart && PQSB_SECRET_ITEM_RE.test(items[i])) {
      i++;
    }
    const openingCount = i - openingsStart;
    const indicesStart = i;
    while (i < topStart && QSB_SMALL_INT_RE.test(items[i])) {
      i++;
    }
    const indexCount = i - indicesStart;
    if (openingCount < 1 || keyCount - 2 !== openingCount || indexCount !== openingCount) {
      return null;
    }
    groups.push({ start, keysStart, openingsStart, indicesStart, entries: openingCount });
  }
  if (!groups.length) {
    return null;
  }
  const markers: Record<number, string> = {};
  groups.forEach((group, idx) => {
    // the bottom group is the last subset component; component 0 is on top
    const n = groups.length - idx;
    markers[group.start] = $localize`:@@pqsb.unlock.public-scalars-group:Component ${n}:componentNumber: signature T, keys A and B`;
    markers[group.keysStart + 2] = $localize`:@@pqsb.unlock.dummy-keys:Component ${n}:componentNumber: dummy keys (${group.entries}:entryCount: entries)`;
    markers[group.openingsStart] = $localize`:@@pqsb.unlock.table-openings:Component ${n}:componentNumber: table openings (${group.entries}:entryCount: entries)`;
    markers[group.indicesStart] = $localize`:@@pqsb.unlock.table-indices:Component ${n}:componentNumber: table indices (${group.entries}:entryCount: entries)`;
  });
  markers[topStart] = $localize`:@@pqsb.unlock.public-scalars-group:Component ${0}:componentNumber: signature T, keys A and B`;
  return markers;
}

/** labels for the ScriptSig items of a Legacy PQSB spend, keyed by ASM instruction index, named as Espresso's docs name
 * them. Bottom first, for components 3, 2 and 1: the scalar index, opening S, T, A, B, the dummy keys, the list openings
 * and the list indices; then component 0's scalar index, S, B, T and A; the co-signature on top. */
export function pqsbUnlockMarkers(scriptsigAsm: string | undefined): Record<number, string> | null {
  if (!scriptsigAsm) {
    return null;
  }
  const items = scriptsigAsm.split('OP_').map(instruction => instruction.trim()).filter(instruction => instruction !== '');
  if (items.length < 12) {
    return null;
  }
  const ownerSigIdx = items.length - 1;
  if (!isStandardDERSig(extractAsmPushHex(items[ownerSigIdx]))) {
    return pqsbPublicScalarsUnlockMarkers(items);
  }
  const pinningStart = ownerSigIdx - 5;
  if (
    pinningStart < 6
    || !QSB_SMALL_INT_RE.test(items[pinningStart])
    || !isShortNonceDERSig(extractAsmPushHex(items[pinningStart + 1]))
    || !QSB_PUBKEY_RE.test(items[pinningStart + 2])
    || !isShortNonceDERSig(extractAsmPushHex(items[pinningStart + 3]))
    || !QSB_PUBKEY_RE.test(items[pinningStart + 4])
  ) {
    return null;
  }

  const rounds: { menuIndex: number; sigsStart: number; keysStart: number; secretsStart: number; indicesStart: number; entries: number }[] = [];
  let i = 0;
  while (i < pinningStart) {
    if (!QSB_SMALL_INT_RE.test(items[i])) {
      return null;
    }
    const menuIndex = i++;
    const sigsStart = i;
    while (i < pinningStart && isShortNonceDERSig(extractAsmPushHex(items[i]))) {
      i++;
    }
    const sigCount = i - sigsStart;
    const keysStart = i;
    while (i < pinningStart && QSB_PUBKEY_RE.test(items[i])) {
      i++;
    }
    const keyCount = i - keysStart;
    const secretsStart = i;
    while (i < pinningStart && PQSB_SECRET_ITEM_RE.test(items[i])) {
      i++;
    }
    const secretCount = i - secretsStart;
    const indicesStart = i;
    while (
      i < pinningStart
      && QSB_SMALL_INT_RE.test(items[i])
      && !(i + 1 < pinningStart && isShortNonceDERSig(extractAsmPushHex(items[i + 1])))
    ) {
      i++;
    }
    const indexCount = i - indicesStart;
    // S and T, then A, B and one dummy key, list opening and list index for each list entry the component opens
    if (sigCount !== 2 || secretCount < 1 || keyCount - 2 !== secretCount || indexCount !== secretCount) {
      return null;
    }
    rounds.push({ menuIndex, sigsStart, keysStart, secretsStart, indicesStart, entries: secretCount });
  }
  if (!rounds.length) {
    return null;
  }

  const markers: Record<number, string> = {};
  const totalRounds = rounds.length;
  rounds.forEach((round, idx) => {
    // the bottom group is component 3; component 0 sits above component 1
    const n = totalRounds - idx;
    markers[round.menuIndex] = $localize`:@@pqsb.unlock.scalar-index:Component ${n}:componentNumber: scalar index`;
    markers[round.sigsStart] = $localize`:@@pqsb.unlock.component-group:Component ${n}:componentNumber: opening, signature T, keys A and B`;
    markers[round.keysStart + 2] = $localize`:@@pqsb.unlock.dummy-keys:Component ${n}:componentNumber: dummy keys (${round.entries}:entryCount: entries)`;
    markers[round.secretsStart] = $localize`:@@pqsb.unlock.list-openings:Component ${n}:componentNumber: list openings (${round.entries}:entryCount: entries)`;
    markers[round.indicesStart] = $localize`:@@pqsb.unlock.list-indices:Component ${n}:componentNumber: list indices (${round.entries}:entryCount: entries)`;
  });
  markers[pinningStart] = $localize`:@@pqsb.unlock.scalar-index:Component ${0}:componentNumber: scalar index`;
  markers[pinningStart + 1] = $localize`:@@pqsb.unlock.component-0-group:Component 0 opening, key B, signature T, key A`;
  markers[ownerSigIdx] = $localize`:@@pqsb.unlock.cosignature:Co-signature`;
  return markers;
}

function isPqsbTagItem(item: string): boolean {
  return (item.length === 40 || item.length === 64) && !isShortNonceDERSig(item);
}

/** labels for SegWit PQSB witnesses that push the tags and indices as separate runs instead of with each position */
function pqsbGroupedWitnessUnlockMarkers(witness: string[]): Record<number, string> | null {
  const scriptIdx = witness.length - 1;
  const markers: Record<number, string> = {};
  const rounds: number[] = [];
  const indexRuns: { start: number; count: number }[] = [];
  let i = 1;
  while (i < scriptIdx) {
    const start = i;
    if (
      i + 4 <= scriptIdx
      && isShortNonceDERSig(witness[i])
      && PQSB_COMPRESSED_PUBKEY_RE.test(witness[i + 1])
      && isShortNonceDERSig(witness[i + 2])
      && PQSB_COMPRESSED_PUBKEY_RE.test(witness[i + 3])
    ) {
      rounds.push(i);
      i += 4;
    } else if (isPqsbTagItem(witness[i])) {
      while (i < scriptIdx && isPqsbTagItem(witness[i])) {
        i++;
      }
      markers[start] = i - start === 1
        ? $localize`:@@pqsb.unlock.tag:Tag`
        : $localize`:@@pqsb.unlock.tags:Tags (${i - start}:entryCount: entries)`;
    } else if (witness[i].length <= 4) {
      while (i < scriptIdx && witness[i].length <= 4) {
        i++;
      }
      indexRuns.push({ start, count: i - start });
    } else {
      return null;
    }
  }
  if (!rounds.length) {
    return null;
  }
  markers[0] = $localize`:@@pqsb.unlock.ordinary-signature:Ordinary signature`;
  rounds.forEach((sigsStart, idx) => {
    // the position nearest the top of the stack is checked first
    markers[sigsStart] = $localize`:@@pqsb.unlock.position-group:Position ${rounds.length - idx}:positionNumber: signature T, key A, opening, key B`;
  });
  // one index straight after each position's group belongs to that position, as in the per-position layout
  const indicesFollowRounds = indexRuns.length === rounds.length
    && indexRuns.every((run, idx) => run.count === 1 && run.start === rounds[idx] + 4);
  indexRuns.forEach((run, idx) => {
    if (indicesFollowRounds) {
      markers[run.start] = $localize`:@@pqsb.unlock.position-index:Position ${rounds.length - idx}:positionNumber: index`;
    } else if (run.count === 1) {
      markers[run.start] = $localize`:@@pqsb.unlock.index:Index`;
    } else {
      markers[run.start] = $localize`:@@pqsb.unlock.indices:Indices (${run.count}:entryCount: entries)`;
    }
  });
  markers[scriptIdx] = $localize`:@@pqsb.unlock.witness-script:PQSB witness script`;
  return markers;
}

/** labels for the witness stack items of a SegWit PQSB (P2WSH) spend, keyed by witness index */
export function pqsbWitnessUnlockMarkers(witness: string[] | undefined): Record<number, string> | null {
  if (!witness || witness.length < 7) {
    return null;
  }
  if (!isStandardDERSig(witness[0])) {
    return null;
  }
  const scriptIdx = witness.length - 1;
  const rounds: { secretIdx?: number; sigsStart: number; indexIdx: number }[] = [];
  let i = 1;
  while (i < scriptIdx) {
    let secretIdx: number | undefined;
    if ((witness[i].length === 40 || witness[i].length === 64) && !isShortNonceDERSig(witness[i])) {
      secretIdx = i++;
    }
    const sigsStart = i;
    if (
      i + 4 >= scriptIdx
      || !isShortNonceDERSig(witness[i])
      || !PQSB_COMPRESSED_PUBKEY_RE.test(witness[i + 1])
      || !isShortNonceDERSig(witness[i + 2])
      || !PQSB_COMPRESSED_PUBKEY_RE.test(witness[i + 3])
      || witness[i + 4].length > 4
    ) {
      return pqsbGroupedWitnessUnlockMarkers(witness);
    }
    const indexIdx = i + 4;
    rounds.push({ secretIdx, sigsStart, indexIdx });
    i += 5;
  }
  if (!rounds.length) {
    return null;
  }

  const markers: Record<number, string> = {
    0: $localize`:@@pqsb.unlock.ordinary-signature:Ordinary signature`,
  };
  const totalRounds = rounds.length;
  rounds.forEach((round, idx) => {
    const roundNumber = totalRounds - idx;
    if (round.secretIdx !== undefined) {
      markers[round.secretIdx] = $localize`:@@pqsb.unlock.position-tag:Position ${roundNumber}:positionNumber: tag`;
    }
    markers[round.sigsStart] = $localize`:@@pqsb.unlock.position-group:Position ${roundNumber}:positionNumber: signature T, key A, opening, key B`;
    markers[round.indexIdx] = $localize`:@@pqsb.unlock.position-index:Position ${roundNumber}:positionNumber: index`;
  });
  markers[scriptIdx] = $localize`:@@pqsb.unlock.witness-script:PQSB witness script`;
  return markers;
}

export interface PqsbParameter {
  label: string;
  value: string;
}

/** the protocol parameters that a PQSB input's lock script and witness fix, named as Espresso's docs name them */
export function pqsbParameters(vin: {
  prevout?: { scriptpubkey?: string; scriptpubkey_type?: string } | null;
  witness?: string[];
  scriptsig?: string;
}): PqsbParameter[] | null {
  // PQSB needs ECDSA signatures, so a taproot script is never PQSB: skip parsing it (inscriptions can be megabytes)
  const witnessScript = vin.prevout?.scriptpubkey_type !== 'v1_p2tr' ? extractInputWitnessScriptHex(vin) : undefined;
  const hex = witnessScript ?? vin.prevout?.scriptpubkey;
  if (postQuantumScheme(hex) !== 'pqsb') {
    return null;
  }
  const bytes = hexToBytes(hex);
  const ops = parseScriptOps(bytes);
  // the list of dummy signatures makes a lock Legacy PQSB, as in postQuantumLockMarkers
  const legacy = analyzeBinohashOps(bytes, ops);
  // each length check is on a signature T: one for each position of a SegWit lock, one for each Legacy component
  const lengths = ops
    .map((op, i) => isExactOp(op, opcodes.OP_SIZE) && isExactOp(ops[i + 2], opcodes.OP_EQUALVERIFY) ? smallScriptNumber(ops[i + 1], 2) : null)
    .filter(length => length !== null);
  const runs: string[] = [];
  for (let i = 0, j = 0; i < lengths.length; i = j) {
    while (lengths[j] === lengths[i]) {
      j++;
    }
    runs.push(j - i > 1 ? `${j - i} × ${lengths[i]}` : `${lengths[i]}`);
  }
  const inBytes = (size: string | number): string => $localize`:@@pqsb.parameter.bytes:${size}:size: bytes`;
  const key = (op: ParsedScriptOp | undefined): string | false => op?.data?.length === 33 && bytesToHex(op.data);
  const rows: [string, string | number | false][] = [
    [$localize`:@@pqsb.parameter.lock:lock`, legacy ? 'Legacy PQSB' : 'SegWit PQSB'],
    [legacy ? $localize`:@@pqsb.parameter.components:components` : $localize`:@@pqsb.parameter.positions:positions`, lengths.length],
    [$localize`:@@pqsb.parameter.lengths-of-t:lengths of T`, inBytes(runs.join(', '))],
  ];
  if (legacy) {
    rows.push(
      // a component's OP_CHECKMULTISIG takes keys A and B and one dummy key for each entry it opens
      [$localize`:@@pqsb.parameter.openings:openings`, legacy.checkmultisigIndices.map(i => smallScriptNumber(ops[i - 1], 1) - 2).join(', ')],
      [
        legacy.pools.length > 1 ? $localize`:@@pqsb.parameter.table-entries:table entries` : $localize`:@@pqsb.parameter.list-entries:list entries`,
        legacy.pools.map(pool => pool.dummyCount).join(', '),
      ],
      [$localize`:@@pqsb.parameter.cosignature-key:co-signature key`, isExactOp(ops[4], opcodes.OP_CHECKSIGVERIFY) && key(ops[3])],
    );
  } else {
    rows.push(
      [$localize`:@@pqsb.parameter.commitments:commitments`, pqsbLeadingCommitments(ops)],
      // a lock with tags over groups joins a group's indices by subtraction; a lock with pins has one tag for each pin
      [
        ops.some(op => isExactOp(op, opcodes.OP_SUB)) ? $localize`:@@pqsb.parameter.tags:tags` : $localize`:@@pqsb.parameter.pins:pins`,
        witnessScript ? vin.witness.slice(1, -1).filter(isPqsbTagItem).length : 0,
      ],
      [$localize`:@@pqsb.parameter.ordinary-key:ordinary key`, isExactOp(ops[ops.length - 1], opcodes.OP_CHECKSIG) && key(ops[ops.length - 2])],
    );
  }
  rows.push([$localize`:@@pqsb.parameter.script-size:script size`, inBytes(bytes.length)]);
  return rows.filter(([, value]) => value).map(([label, value]) => ({ label, value: `${value}` }));
}

/** labels for the ScriptSig items of a supported post-quantum spend, keyed by ASM instruction index */
export function postQuantumUnlockMarkers(scheme: PostQuantumScheme | undefined, scriptsigAsm: string | undefined): Record<number, string> | null {
  if (scheme === 'pqb-v1') {
    return pqbUnlockItems(scriptsigAsm) ? pqbUnlockMarkers() : null;
  }
  if (scheme === 'qsb') {
    return qsbUnlockMarkers(scriptsigAsm);
  }
  if (scheme === 'pqsb') {
    return pqsbUnlockMarkers(scriptsigAsm);
  }
  return null;
}

/** Returns the last push of a script as a number, the push can be OP_0, OP_PUSHNUM_<1-16>, or OP_PUSHBYTES_<1-75> */
function popScriptNumberOperand(ops: string[]): number | undefined {
  if (!ops.length) {
    return;
  }

  const token = ops.pop();
  if (!token) {
    return;
  }

  if (token === 'OP_0') {
    return 0;
  }

  if (token.startsWith('OP_PUSHNUM_')) {
    const digits = token.match(/[0-9]+/);
    if (!digits) {
      return;
    }
    return parseInt(digits[0], 10);
  }

  if (!token.startsWith('OP_')) {
    const pushOp = ops.pop();
    const pushBytes = pushOp?.match(/^OP_PUSHBYTES_(\d+)$/);
    if (!pushBytes) {
      return;
    }

    const byteCount = parseInt(pushBytes[1], 10);
    if (!byteCount || !/^[0-9a-fA-F]+$/.test(token) || token.length !== byteCount * 2) {
      return;
    }

    let value = 0;
    for (let i = 0; i < byteCount; i++) {
      const byteHex = token.slice(i * 2, i * 2 + 2);
      const byte = parseInt(byteHex, 16);
      if (Number.isNaN(byte)) {
        return;
      }
      value |= byte << (8 * i);
    }
    return value;
  }

  return;
}

/** extracts m and n from a multisig script (asm), returns nothing if it is not a multisig script */
export function parseMultisigScript(script: string): undefined | { m: number, n: number } {
  if (!script) {
    return;
  }
  const ops = script.split(' ');
  if (ops.length < 3 || ops.pop() !== 'OP_CHECKMULTISIG') {
    return;
  }
  const n = popScriptNumberOperand(ops);
  if (n === undefined) {
    return;
  }
  if (ops.length < n * 2 + 1) {
    return;
  }
  // pop n public keys
  for (let i = 0; i < n; i++) {
    if (!/^0((2|3)\w{64}|4\w{128})$/.test(ops.pop() || '')) {
      return;
    }
    if (!/^OP_PUSHBYTES_(33|65)$/.test(ops.pop() || '')) {
      return;
    }
  }
  const m = popScriptNumberOperand(ops);
  if (m === undefined) {
    return;
  }

  if (ops.length) {
    return;
  }

  return { m, n };
}

export function parseTapscriptMultisig(script: string): undefined | { m: number, n: number } {
  if (!script) {
    return;
  }

  const ops = script.split(' ');
  // At minimum, 2 pubkey group (3 tokens) + m push + final opcode = 8 tokens
  if (ops.length < 8) {
    return;
  }

  const finalOp = ops.pop();
  if (!['OP_NUMEQUAL', 'OP_NUMEQUALVERIFY', 'OP_GREATERTHANOREQUAL', 'OP_GREATERTHAN', 'OP_EQUAL', 'OP_EQUALVERIFY'].includes(finalOp)) {
    return;
  }

  let m = popScriptNumberOperand(ops);
  if (m === undefined) {
    return;
  }

  if (finalOp === 'OP_GREATERTHAN') {
    m += 1;
  }

  if (ops.length % 3 !== 0) {
    return;
  }
  const n = ops.length / 3;
  if (n < 1) {
    return;
  }

  for (let i = 0; i < n; i++) {
    const push = ops.shift();
    const pubkey = ops.shift();
    const sigOp = ops.shift();

    if (push !== 'OP_PUSHBYTES_32') {
      return;
    }
    if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) {
      return;
    }
    if (sigOp !== (i === 0 ? 'OP_CHECKSIG' : 'OP_CHECKSIGADD')) {
      return;
    }
  }

  if (ops.length) {
    return;
  }

  return { m, n };
}

export function parseTapscriptUnanimousMultisig(script: string): undefined | number {
  if (!script) {
    return;
  }

  const ops = script.split(' ');
  // At minimum, 2 pubkey group (3 tokens) = 6 tokens
  if (ops.length < 6) {
    return;
  }

  if (ops.length % 3 !== 0) {
    return;
  }

  const n = ops.length / 3;

  for (let i = 0; i < n; i++) {
    const pushOp = ops.shift();
    const pubkey = ops.shift();
    const sigOp = ops.shift();

    if (pushOp !== 'OP_PUSHBYTES_32') {
      return;
    }
    if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) {
      return;
    }
    if (i < n - 1) {
      if (sigOp !== 'OP_CHECKSIGVERIFY') {
        return;
      }
    } else {
      // Last opcode can be either CHECKSIG or CHECKSIGVERIFY
      if (!(sigOp === 'OP_CHECKSIGVERIFY' || sigOp === 'OP_CHECKSIG')) {
        return;
      }
    }
  }

  if (ops.length) {
    return;
  }

  return n;
}

export function getVarIntLength(n: number): number {
  if (n < 0xfd) {
    return 1;
  } else if (n <= 0xffff) {
    return 3;
  } else if (n <= 0xffffffff) {
    return 5;
  } else {
    return 9;
  }
}

function powMod(x: bigint, power: number, modulo: bigint): bigint {
  for (let i = 0; i < power; i++) {
    x = (x * x) % modulo;
  }
  return x;
}

function sqrtMod(x: bigint, P: bigint): bigint {
  const b2 = (x * x * x) % P;
  const b3 = (b2 * b2 * x) % P;
  const b6 = (powMod(b3, 3, P) * b3) % P;
  const b9 = (powMod(b6, 3, P) * b3) % P;
  const b11 = (powMod(b9, 2, P) * b2) % P;
  const b22 = (powMod(b11, 11, P) * b11) % P;
  const b44 = (powMod(b22, 22, P) * b22) % P;
  const b88 = (powMod(b44, 44, P) * b44) % P;
  const b176 = (powMod(b88, 88, P) * b88) % P;
  const b220 = (powMod(b176, 44, P) * b44) % P;
  const b223 = (powMod(b220, 3, P) * b3) % P;
  const t1 = (powMod(b223, 23, P) * b22) % P;
  const t2 = (powMod(t1, 6, P) * b2) % P;
  const root = powMod(t2, 2, P);
  return root;
}

const curveP = BigInt(`0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F`);

/**
 * This function tells whether the point given is a DER encoded point on the ECDSA curve.
 * @param {string} pointHex The point as a hex string (*must not* include a '0x' prefix)
 * @returns {boolean} true if the point is on the SECP256K1 curve
 */
export function isPoint(pointHex: string): boolean {
  if (!pointHex?.length) {
    return false;
  }
  if (
    !(
      // is uncompressed
      (
        (pointHex.length === 130 && pointHex.startsWith('04')) ||
        // OR is compressed
        (pointHex.length === 66 &&
          (pointHex.startsWith('02') || pointHex.startsWith('03')))
      )
    )
  ) {
    return false;
  }

  // Function modified slightly from noble-curves


  // Now we know that pointHex is a 33 or 65 byte hex string.
  const isCompressed = pointHex.length === 66;

  const x = BigInt(`0x${pointHex.slice(2, 66)}`);
  if (x >= curveP) {
    return false;
  }

  if (!isCompressed) {
    const y = BigInt(`0x${pointHex.slice(66, 130)}`);
    if (y >= curveP) {
      return false;
    }
    // Just check y^2 = x^3 + 7 (secp256k1 curve)
    return (y * y) % curveP === (x * x * x + 7n) % curveP;
  } else {
    // Get unaltered y^2 (no mod p)
    const ySquared = (x * x * x + 7n) % curveP;
    // Try to sqrt it, it will round down if not perfect root
    const y = sqrtMod(ySquared, curveP);
    // If we square and it's equal, then it was a perfect root and valid point.
    return (y * y) % curveP === ySquared;
  }
}

/** BIP65 locktime threshold: values below are block heights, values at or above are UNIX timestamps */
export const LOCKTIME_THRESHOLD = 500000000;

/**
 * Detects OP_CLTV and OP_CSV operands in an ASM instruction list.
 *
 * Returns a map of instruction index -> tooltip, keyed on the push that
 * carries the operand.
 *
 * Assumes the standard pattern of a 1-5 byte data push immediately followed by
 * OP_CLTV is a locktime operand. BIP65 raises the CScriptNum limit to 5 bytes so
 * the whole uint32 nLockTime range stays reachable: a locktime at or above 2^31
 * needs a fifth byte to keep the sign bit clear. The pushed bytes are interpreted
 * as an unsigned little-endian integer; this is purely a display hint, not
 * consensus validation.
 *
 * For OP_CSV: the highest bit of the last byte is the sign, negative values display as invalid.
 * Bit 31 disables the check, the low 16 bits give the delay in blocks
 * or in 512-second units if bit 22 is set.
 *
 * @param instructions ASM instructions (already split on 'OP_')
 */
export function detectTimelockTooltips(instructions: string[]): Map<number, string> {
  const timelockTooltips: Map<number, string> = new Map();
  for (let i = 0; i < instructions.length; i++) {
    const instruction = instructions[i];
    const parts = instruction.split(' ');
    const opcode = parts[0];
    const args = parts.slice(1);

    const pushMatch = opcode.match(/^PUSHBYTES_([1-5])$/);
    if (pushMatch && args.length > 0) {
      const byteCount = parseInt(pushMatch[1], 10);
      const expectedLength = byteCount * 2;

      if (args[0].length === expectedLength && /^[0-9a-fA-F]+$/.test(args[0])) {
        if (i + 1 < instructions.length) {
          const nextOpcode = instructions[i + 1].split(' ')[0];
          if (nextOpcode === 'CLTV' || nextOpcode === 'CSV') {
            const bytes = args[0].match(/.{2}/g) || [];
            const littleEndianValue = bytes.reverse().join('');
            const value = parseInt(littleEndianValue, 16);
            if (nextOpcode === 'CSV') {
              const signBit = 2 ** (byteCount * 8 - 1);
              const sequence = value >= signBit ? -(value - signBit) : value;
              timelockTooltips.set(i, formatCsvSequence(sequence));
            } else {
              timelockTooltips.set(i, formatCltvTimestamp(value));
            }
          }
        }
      }
    }
  }
  return timelockTooltips;
}

/** Formats a BIP68/112 operand as a relative block count or time interval */
export function formatCsvSequence(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 0 || sequence > 0x7fffffffff) {
    return 'Invalid relative locktime';
  }
  if (sequence & 0x80000000) {
    return 'Relative locktime disabled (CSV acts as NOP)';
  }
  const value = sequence & 0xffff;
  if (!(sequence & 0x00400000)) {
    return `Relative locktime: ${value} block${value === 1 ? '' : 's'}`;
  }
  let seconds = value * 512;
  const duration: string[] = [];
  for (const [size, singular, plural] of [
    [86400, 'i18nDay', 'i18nDays'],
    [3600, 'i18nHour', 'i18nHours'],
    [60, 'i18nMinute', 'i18nMinutes'],
    [1, 'i18nSecond', 'i18nSeconds'],
  ] as const) {
    const count = Math.floor(seconds / size);
    if (count) {
      const dateStrings = dates(count);
      duration.push(dateStrings[count === 1 ? singular : plural]);
      seconds %= size;
    }
  }
  return `Relative locktime: ${duration.join(' ') || dates(0).i18nSeconds}`;
}

/** Formats a BIP65 locktime value as a human-readable block height or UTC timestamp */
export function formatCltvTimestamp(timestamp: number): string {
  if (isNaN(timestamp) || timestamp < 0 || timestamp > 4294967295) {
    return 'Invalid locktime';
  }
  if (timestamp < LOCKTIME_THRESHOLD) {
    return `Block height: ${timestamp}`;
  }
  const date = new Date(timestamp * 1000);
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}