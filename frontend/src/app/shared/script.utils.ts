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
  pqb: () => ({ type: 'pqb', label: 'PQB', tooltip: $localize`:@@pqb.tooltip:Post-Quantum Bitcoin lock (PQB v1)`, faq: 'what-is-a-post-quantum-output' }),
  qsb: () => ({ type: 'qsb', label: 'QSB', tooltip: $localize`:@@qsb.tooltip:Quantum-Safe Bitcoin lock (QSB)`, faq: 'what-is-a-post-quantum-output' }),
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
  const scheme = type === 'scriptpubkey' && postQuantumScheme(script_hex);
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

const PQB_MASKED_SHA256 = 'f298beb86ad45a0c210e52a93bd1cf45d145899af88d8909f06840a60024d99b';

/** detects a fireblocks-labs/pqb v1 lock: a 4,696-byte script whose sha256, with every 20-byte push (the seed-derived hashes) zeroed, matches PQB v1 */
export function isPqbScript(hex: string): boolean {
  if (hex?.length !== 9392) {
    return false;
  }
  const script = hexToBytes(hex);
  let i = 0;
  while (i < script.length) {
    const op = script[i++];
    if (op === 0 || op > 0x4e) {
      continue;
    }
    let length = op;
    if (op === 0x4c) {
      length = script[i];
      i += 1;
    } else if (op === 0x4d) {
      length = script[i] | (script[i + 1] << 8);
      i += 2;
    } else if (op === 0x4e) {
      length = (script[i] | (script[i + 1] << 8) | (script[i + 2] << 16) | (script[i + 3] << 24)) >>> 0;
      i += 4;
    }
    if (length === 20) {
      script.fill(0, i, i + 20);
    }
    i += length;
  }
  return bytesToHex(hash(script)) === PQB_MASKED_SHA256;
}

// every lock built by StarkWare's QSB tool starts by pushing the same pinning signature, derived from the label 'qsb_pin_nonce'
const QSB_PREFIX = '383035022100cd5d30548bce1250c3c711be4b9a92d2716a8942d44d60954bfc8cd784658fa9021046a0e8dfe7826f5522c56def38a8f75e01';

/** the post-quantum lock scheme a script follows (fireblocks-labs/pqb v1 or StarkWare's QSB), if any */
export function postQuantumScheme(hex: string): 'pqb' | 'qsb' | undefined {
  if (hex?.startsWith(QSB_PREFIX)) {
    return 'qsb';
  }
  return isPqbScript(hex) ? 'pqb' : undefined;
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