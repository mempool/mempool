import { hash as sha256 } from '@app/shared/sha256';
import { ripemd160, sha1 } from '@noble/hashes/legacy.js';
import { hexStringToUint8Array, uint8ArrayToHexString, isDERSig, isWitnessProgram, parseTaproot } from '@app/shared/transaction.utils';
import { isPoint } from '@app/shared/script.utils';
import { SigChecker, SigResult, SigVersion } from '@app/shared/sighash';
import { Vin } from '@interfaces/electrs.interface';

export type ScriptSection = 'scriptsig' | 'scriptpubkey' | 'witness' | 'redeemscript' | 'witnessscript' | 'tapscript' | 'template';
export type OpCategory = 'push' | 'stack' | 'arith' | 'compare' | 'crypto' | 'flow' | 'locktime' | 'disabled' | 'invalid';

export interface ScriptOp {
  code: number | null; // null for witness items, which have no opcode byte
  name: string;
  data?: string;
  prefix?: string;
  section: ScriptSection;
  inner?: ScriptSection; // nested box inside a template: where the hash comes from
  label?: string;
  error?: string;
}

export interface ScriptProgram {
  ops: ScriptOp[];
  tapscript: boolean;
  tooLarge?: boolean; // known to be over the budget before it was built (see withinBudget)
  emptyRedeem?: boolean; // P2SH whose redeem script has no opcodes: no op starts its section, but the BIP16 handover still happens
}

export interface OpContext {
  stack: string[];
  alt: string[];
  exec: ConditionStack;
  op: ScriptOp;
  executing: boolean;
  tapscript: boolean;
  verifier: SigVerifier;
  txChecker: SigChecker | null;
}

export interface SigVerifier {
  checkSig(sig: string, pubkey: string, opSigs?: string[]): boolean;
  countOps(count: number): void;
}

export interface OpcodeDef {
  name: string;
  category: OpCategory;
  description: string;
  reads: number | ((stack: string[]) => number);
  removes?: number;
  flow?: boolean; // IF/NOTIF/ELSE/ENDIF also run inside a branch that isn't executed
  run?: (ctx: OpContext) => void;
}

export class ScriptError extends Error {}

const errors = {
  underflow: $localize`:@@script-debugger.error.underflow:Not enough items on the stack`,
  altUnderflow: $localize`:@@script-debugger.error.alt-underflow:The alt stack is empty`,
  verify: $localize`:@@script-debugger.error.verify:Verification failed`,
  opReturn: $localize`:@@script-debugger.error.op-return:OP_RETURN makes the script fail`,
  unbalanced: $localize`:@@script-debugger.error.unbalanced:Unbalanced conditional`,
  disabled: $localize`:@@script-debugger.error.disabled:Disabled opcode`,
  invalid: $localize`:@@script-debugger.error.invalid:Invalid opcode`,
  truncated: $localize`:@@script-debugger.error.truncated:Push goes past the end of the script`,
  tapscriptOnly: $localize`:@@script-debugger.error.tapscript-only:Only valid in tapscript`,
  notInTapscript: $localize`:@@script-debugger.error.not-in-tapscript:Not allowed in tapscript`,
  stackLimit: $localize`:@@script-debugger.error.stack-limit:More than 1000 items on the stacks`,
  endFalse: $localize`:@@script-debugger.error.end-false:The script did not end with a single true item`,
  numOverflow: $localize`:@@script-debugger.error.num-overflow:Number is too long`,
  sigInvalid: $localize`:@@script-debugger.error.sig-invalid:Invalid signature`,
  pubkeyEmpty: $localize`:@@script-debugger.error.pubkey-empty:Empty public key`,
  itemSize: $localize`:@@script-debugger.error.item-size:Item is longer than 520 bytes`,
  scriptSize: $localize`:@@script-debugger.error.script-size:The script is longer than 10,000 bytes`,
  opCount: $localize`:@@script-debugger.error.op-count:More than 201 opcodes`,
  keyCount: $localize`:@@script-debugger.error.key-count:The number of public keys must be between 0 and 20`,
  sigCount: $localize`:@@script-debugger.error.sig-count:The number of signatures must be between 0 and the number of public keys`,
  dummyNotEmpty: $localize`:@@script-debugger.error.dummy-not-empty:The extra item CHECKMULTISIG removes must be empty`,
  minimalIf: $localize`:@@script-debugger.error.minimal-if:In tapscript, the condition must be empty or 01`,
  negativeLock: $localize`:@@script-debugger.error.negative-lock:The lock is a negative number`,
  lockTime: $localize`:@@script-debugger.error.lock-time:The transaction's locktime doesn't meet this lock`,
  sequence: $localize`:@@script-debugger.error.sequence:The input's sequence doesn't meet this lock`,
};

const MAX_STACK = 1000;
const MAX_ITEM_BYTES = 520;
const MAX_SCRIPT_BYTES = 10_000;
const MAX_SCRIPT_OPS = 201;
const MAX_MULTISIG_KEYS = 20;
const CSV_DISABLED = 0x80000000;
const OP_16 = 0x60;
const MAX_LOCK_BYTES = 5;
const MAX_NUM_BYTES = 4;
const NO_CODE_SEPARATOR = -1;
const TAPSCRIPT_NO_CODE_SEPARATOR = 0xffffffff;
const TAPSCRIPT_PUBKEY_HEX_LENGTH = 64;
const NO_OP_INDEX = -1;

export function decodeNum(hex: string): number {
  return decodeNumUpTo(hex, MAX_NUM_BYTES);
}

function decodeNumUpTo(hex: string, maxBytes: number): number {
  const bytes = hexStringToUint8Array(hex);
  if (bytes.length > maxBytes) {
    throw new ScriptError(errors.numOverflow);
  }
  if (!bytes.length) {
    return 0;
  }
  let value = 0;
  for (let i = bytes.length - 1; i >= 0; i--) {
    value = value * 256 + (i === bytes.length - 1 ? bytes[i] & 0x7f : bytes[i]);
  }
  return bytes[bytes.length - 1] & 0x80 ? -value : value;
}

export function encodeNum(n: number): string {
  const bytes: number[] = [];
  let abs = Math.abs(n);
  while (abs > 0) {
    bytes.push(abs % 256);
    abs = Math.floor(abs / 256);
  }
  if (bytes.length && bytes[bytes.length - 1] & 0x80) {
    bytes.push(n < 0 ? 0x80 : 0x00);
  } else if (n < 0) {
    bytes[bytes.length - 1] |= 0x80;
  }
  return uint8ArrayToHexString(new Uint8Array(bytes));
}

export function castToBool(hex: string): boolean {
  const bytes = hexStringToUint8Array(hex);
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) {
      return !(i === bytes.length - 1 && bytes[i] === 0x80); // negative zero
    }
  }
  return false;
}

const TRUE = '01';
const FALSE = '';

function popN(stack: string[], n: number): string[] {
  if (stack.length < n) {
    throw new ScriptError(errors.underflow);
  }
  return stack.splice(stack.length - n, n);
}

function pop(stack: string[]): string {
  return popN(stack, 1)[0];
}

function peek(stack: string[], depth = 0): string {
  if (stack.length <= depth) {
    throw new ScriptError(errors.underflow);
  }
  return stack[stack.length - 1 - depth];
}

// PICK / ROLL: pops n, the depth of the item to copy / move. Negative fails like a missing item (Core: invalid stack operation)
function position(stack: string[]): number {
  const n = decodeNum(pop(stack));
  if (n < 0) {
    throw new ScriptError(errors.underflow);
  }
  return n;
}

function hashHex(fn: (data: Uint8Array) => Uint8Array, hex: string): string {
  return uint8ArrayToHexString(fn(hexStringToUint8Array(hex)));
}

// The IF / NOTIF / ELSE / ENDIF condition stack, like Bitcoin Core's ConditionStack: only its size and the position of
// its first false are kept, so "is every open branch on?" is one comparison instead of a scan of every open IF.
// A list scanned on each op made deeply nested scripts (tens of thousands of open IFs) take seconds to run
class ConditionStack {
  private size = 0;
  private firstFalse = -1; // -1: no false entry

  get length(): number {
    return this.size;
  }

  get allTrue(): boolean {
    return this.firstFalse === -1;
  }

  // every open IF except the innermost is on: whether an ELSE / ENDIF itself sits in a branch that runs
  get outerTrue(): boolean {
    return this.firstFalse === -1 || this.firstFalse === this.size - 1;
  }

  push(value: boolean): void {
    if (!value && this.firstFalse === -1) {
      this.firstFalse = this.size;
    }
    this.size++;
  }

  pop(): void {
    if (!this.size) {
      throw new ScriptError(errors.unbalanced);
    }
    this.size--;
    if (this.firstFalse === this.size) {
      this.firstFalse = -1;
    }
  }

  // OP_ELSE. With a false below the innermost IF, the innermost's value doesn't matter, so nothing changes
  toggleTop(): void {
    if (!this.size) {
      throw new ScriptError(errors.unbalanced);
    }
    if (this.firstFalse === -1) {
      this.firstFalse = this.size - 1;
    } else if (this.firstFalse === this.size - 1) {
      this.firstFalse = -1;
    }
  }
}

function verify(value: string): void {
  if (!castToBool(value)) {
    throw new ScriptError(errors.verify);
  }
}

function sigVersion(section: ScriptSection): SigVersion {
  switch (section) {
    case 'scriptsig':
    case 'scriptpubkey':
    case 'redeemscript':
    case 'witness':
      return 'base';
    case 'witnessscript':
    case 'template':
      return 'witness_v0';
    case 'tapscript':
      return 'tapscript';
    default: {
      const unmapped: never = section;
      return unmapped;
    }
  }
}

// Hex of the script push of data (hex) that FindAndDelete looks for: the shortest PUSHDATA form, never OP_1..OP_16
function pushOf(data: string): string {
  const length = data.length / 2;
  const lengthHex = length.toString(16).padStart(2, '0');
  if (length < 0x4c) {
    return lengthHex + data;
  }
  if (length <= 0xff) {
    return '4c' + lengthHex + data;
  }
  return '4d' + lengthHex.padStart(4, '0').replace(/(..)(..)/, '$2$1') + data;
}

function popCondition({ stack, tapscript }: OpContext): boolean {
  const item = pop(stack);
  if (tapscript && item !== TRUE && item !== FALSE) {
    throw new ScriptError(errors.minimalIf);
  }
  return castToBool(item);
}

function multisig({ stack, tapscript, verifier, txChecker }: OpContext): string {
  if (tapscript) {
    throw new ScriptError(errors.notInTapscript);
  }
  const n = decodeNum(pop(stack));
  if (n < 0 || n > MAX_MULTISIG_KEYS) {
    throw new ScriptError(errors.keyCount);
  }
  verifier.countOps(n);
  const keys = popN(stack, n);
  const m = decodeNum(pop(stack));
  if (m < 0 || m > n) {
    throw new ScriptError(errors.sigCount);
  }
  const sigs = popN(stack, m);
  const dummy = pop(stack); // extra item consumed by a historical off-by-one bug
  if (dummy !== FALSE && txChecker && !txChecker.mined) {
    throw new ScriptError(errors.dummyNotEmpty);
  }
  let keyIndex = keys.length - 1;
  for (let sigIndex = sigs.length - 1; sigIndex >= 0; sigIndex--) {
    while (keyIndex >= sigIndex && !verifier.checkSig(sigs[sigIndex], keys[keyIndex], sigs)) {
      keyIndex--;
    }
    if (keyIndex < sigIndex) {
      return FALSE;
    }
    keyIndex--;
  }
  return TRUE;
}

function multisigReads(stack: string[]): number {
  const n = decodeNum(peek(stack));
  const m = decodeNum(peek(stack, n + 1));
  return n + m + 3;
}

type OpRun = (ctx: OpContext) => void;

const unary = (fn: (a: number) => number): OpRun => ({ stack }) => {
  stack.push(encodeNum(fn(decodeNum(pop(stack)))));
};

const binary = (fn: (a: number, b: number) => number): OpRun => ({ stack }) => {
  const [a, b] = popN(stack, 2).map(decodeNum);
  stack.push(encodeNum(fn(a, b)));
};

const andVerify = (run: OpRun): OpRun => (ctx) => {
  run(ctx);
  verify(pop(ctx.stack));
};

const pushData: OpRun = ({ stack, op }) => {
  stack.push(op.data);
};

const pushNum = (n: number): OpRun => ({ stack }) => {
  stack.push(encodeNum(n));
};

const nothing: OpRun = () => undefined;

const equal: OpRun = ({ stack }) => {
  const [a, b] = popN(stack, 2);
  stack.push(a === b ? TRUE : FALSE);
};

const checksig: OpRun = ({ stack, verifier }) => {
  const [sig, pubkey] = popN(stack, 2);
  stack.push(verifier.checkSig(sig, pubkey) ? TRUE : FALSE);
};

function readLock(stack: string[]): number {
  const lock = decodeNumUpTo(peek(stack), MAX_LOCK_BYTES);
  if (lock < 0) {
    throw new ScriptError(errors.negativeLock);
  }
  return lock;
}

const checkLockTime: OpRun = ({ stack, txChecker }) => {
  if (txChecker && !txChecker.mined && !txChecker.checkLockTime(readLock(stack))) {
    throw new ScriptError(errors.lockTime);
  }
};

const checkSequence: OpRun = ({ stack, txChecker }) => {
  if (!txChecker || txChecker.mined) {
    return;
  }
  const lock = readLock(stack);
  if (!(lock & CSV_DISABLED) && !txChecker.checkSequence(lock)) {
    throw new ScriptError(errors.sequence);
  }
};

const describe = {
  pushbytes: (n: number): string => n === 1
    ? $localize`:@@script-debugger.op.pushbyte:Pushes the next byte onto the stack`
    : $localize`:@@script-debugger.op.pushbytes:Pushes the next ${n}:count: bytes onto the stack`,
  pushdata: $localize`:@@script-debugger.op.pushdata:Pushes data onto the stack, with its length given in the next bytes`,
  pushnum: (n: number): string => $localize`:@@script-debugger.op.pushnum:Pushes the number ${n}:number: onto the stack`,
  nop: $localize`:@@script-debugger.op.nop:Does nothing`,
  disabled: $localize`:@@script-debugger.op.disabled:Disabled opcode. A script that contains it is invalid, except in tapscript where it makes the script succeed`,
  invalid: $localize`:@@script-debugger.op.invalid:Invalid opcode. The script fails if it is executed, except in tapscript where it makes the script succeed`,
  verif: $localize`:@@script-debugger.op.verif:Disabled opcode. A script that contains it is invalid`,
};

export const OP_IF = 0x63;
export const OP_NOTIF = 0x64;
export const OP_ELSE = 0x67;
export const OP_ENDIF = 0x68;
const OP_CODESEPARATOR = 0xab;

export const OPCODES: Record<number, OpcodeDef> = {
  0x00: { name: 'OP_0', category: 'push', reads: 0, run: pushData,
    description: $localize`:@@script-debugger.op.0:Pushes an empty item (zero, false) onto the stack` },
  0x4c: { name: 'OP_PUSHDATA1', category: 'push', reads: 0, run: pushData, description: describe.pushdata },
  0x4d: { name: 'OP_PUSHDATA2', category: 'push', reads: 0, run: pushData, description: describe.pushdata },
  0x4e: { name: 'OP_PUSHDATA4', category: 'push', reads: 0, run: pushData, description: describe.pushdata },
  0x4f: { name: 'OP_PUSHNUM_NEG1', category: 'push', reads: 0, run: pushNum(-1), description: describe.pushnum(-1) },
  0x50: { name: 'OP_RESERVED', category: 'invalid', reads: 0, description: describe.invalid },
  0x61: { name: 'OP_NOP', category: 'flow', reads: 0, run: nothing, description: describe.nop },
  0x62: { name: 'OP_VER', category: 'invalid', reads: 0, description: describe.invalid },
  [OP_IF]: { name: 'OP_IF', category: 'flow', reads: 1, flow: true,
    description: $localize`:@@script-debugger.op.if:Pops the top item. If it is false, the following opcodes are read but not executed until ELSE or ENDIF`,
    run: ctx => { ctx.exec.push(ctx.executing ? popCondition(ctx) : false); } },
  [OP_NOTIF]: { name: 'OP_NOTIF', category: 'flow', reads: 1, flow: true,
    description: $localize`:@@script-debugger.op.notif:Pops the top item. If it is true, the following opcodes are read but not executed until ELSE or ENDIF`,
    run: ctx => { ctx.exec.push(ctx.executing ? !popCondition(ctx) : false); } },
  0x65: { name: 'OP_VERIF', category: 'disabled', reads: 0, description: describe.verif },
  0x66: { name: 'OP_VERNOTIF', category: 'disabled', reads: 0, description: describe.verif },
  [OP_ELSE]: { name: 'OP_ELSE', category: 'flow', reads: 0, flow: true,
    description: $localize`:@@script-debugger.op.else:Switches between executing and not executing the opcodes until ENDIF`,
    run: ({ exec }) => exec.toggleTop() },
  [OP_ENDIF]: { name: 'OP_ENDIF', category: 'flow', reads: 0, flow: true,
    description: $localize`:@@script-debugger.op.endif:Ends an IF / ELSE block`,
    run: ({ exec }) => exec.pop() },
  0x69: { name: 'OP_VERIFY', category: 'compare', reads: 1,
    description: $localize`:@@script-debugger.op.verify:Pops the top item. The transaction is invalid if it is false`,
    run: ({ stack }) => verify(pop(stack)) },
  0x6a: { name: 'OP_RETURN', category: 'flow', reads: 0,
    description: $localize`:@@script-debugger.op.return:Makes the script fail immediately`,
    run: () => { throw new ScriptError(errors.opReturn); } },

  0x6b: { name: 'OP_TOALTSTACK', category: 'stack', reads: 1,
    description: $localize`:@@script-debugger.op.toaltstack:Moves the top item onto the alt stack`,
    run: ({ stack, alt }) => { alt.push(pop(stack)); } },
  0x6c: { name: 'OP_FROMALTSTACK', category: 'stack', reads: 0,
    description: $localize`:@@script-debugger.op.fromaltstack:Moves the top item of the alt stack back onto the stack`,
    run: ({ stack, alt }) => {
      if (!alt.length) {
        throw new ScriptError(errors.altUnderflow);
      }
      stack.push(alt.pop());
    } },
  0x6d: { name: 'OP_2DROP', category: 'stack', reads: 2,
    description: $localize`:@@script-debugger.op.2drop:Removes the top two items`,
    run: ({ stack }) => { popN(stack, 2); } },
  0x6e: { name: 'OP_2DUP', category: 'stack', reads: 2, removes: 0,
    description: $localize`:@@script-debugger.op.2dup:Duplicates the top two items`,
    run: ({ stack }) => { stack.push(peek(stack, 1), peek(stack, 0)); } }, // arguments are read before anything is pushed
  0x6f: { name: 'OP_3DUP', category: 'stack', reads: 3, removes: 0,
    description: $localize`:@@script-debugger.op.3dup:Duplicates the top three items`,
    run: ({ stack }) => { stack.push(peek(stack, 2), peek(stack, 1), peek(stack, 0)); } },
  0x70: { name: 'OP_2OVER', category: 'stack', reads: 4, removes: 0,
    description: $localize`:@@script-debugger.op.2over:Copies the third and fourth items to the top`,
    run: ({ stack }) => { stack.push(peek(stack, 3), peek(stack, 2)); } },
  0x71: { name: 'OP_2ROT', category: 'stack', reads: 6,
    description: $localize`:@@script-debugger.op.2rot:Moves the fifth and sixth items to the top`,
    run: ({ stack }) => { const items = popN(stack, 6); stack.push(...items.slice(2), ...items.slice(0, 2)); } },
  0x72: { name: 'OP_2SWAP', category: 'stack', reads: 4,
    description: $localize`:@@script-debugger.op.2swap:Swaps the top two pairs of items`,
    run: ({ stack }) => { const items = popN(stack, 4); stack.push(...items.slice(2), ...items.slice(0, 2)); } },
  0x73: { name: 'OP_IFDUP', category: 'stack', reads: 1, removes: 0,
    description: $localize`:@@script-debugger.op.ifdup:Duplicates the top item if it is not zero`,
    run: ({ stack }) => {
      if (castToBool(peek(stack))) {
        stack.push(peek(stack));
      }
    } },
  0x74: { name: 'OP_DEPTH', category: 'stack', reads: 0,
    description: $localize`:@@script-debugger.op.depth:Pushes the number of items on the stack`,
    run: ({ stack }) => { stack.push(encodeNum(stack.length)); } },
  0x75: { name: 'OP_DROP', category: 'stack', reads: 1,
    description: $localize`:@@script-debugger.op.drop:Removes the top item`,
    run: ({ stack }) => { pop(stack); } },
  0x76: { name: 'OP_DUP', category: 'stack', reads: 1, removes: 0,
    description: $localize`:@@script-debugger.op.dup:Duplicates the item on top of the stack`,
    run: ({ stack }) => { stack.push(peek(stack)); } },
  0x77: { name: 'OP_NIP', category: 'stack', reads: 2,
    description: $localize`:@@script-debugger.op.nip:Removes the second item from the top`,
    run: ({ stack }) => { const [, b] = popN(stack, 2); stack.push(b); } },
  0x78: { name: 'OP_OVER', category: 'stack', reads: 2, removes: 0,
    description: $localize`:@@script-debugger.op.over:Copies the second item to the top`,
    run: ({ stack }) => { stack.push(peek(stack, 1)); } },
  0x79: { name: 'OP_PICK', category: 'stack', reads: stack => decodeNum(peek(stack)) + 2, removes: 1,
    description: $localize`:@@script-debugger.op.pick:Pops a number n, then copies the item n places down to the top`,
    run: ({ stack }) => { stack.push(peek(stack, position(stack))); } },
  0x7a: { name: 'OP_ROLL', category: 'stack', reads: stack => decodeNum(peek(stack)) + 2,
    description: $localize`:@@script-debugger.op.roll:Pops a number n, then moves the item n places down to the top`,
    run: ({ stack }) => { const n = position(stack); peek(stack, n); stack.push(...stack.splice(stack.length - 1 - n, 1)); } },
  0x7b: { name: 'OP_ROT', category: 'stack', reads: 3,
    description: $localize`:@@script-debugger.op.rot:Moves the third item to the top`,
    run: ({ stack }) => { const [a, b, c] = popN(stack, 3); stack.push(b, c, a); } },
  0x7c: { name: 'OP_SWAP', category: 'stack', reads: 2,
    description: $localize`:@@script-debugger.op.swap:Swaps the top two items`,
    run: ({ stack }) => { const [a, b] = popN(stack, 2); stack.push(b, a); } },
  0x7d: { name: 'OP_TUCK', category: 'stack', reads: 2,
    description: $localize`:@@script-debugger.op.tuck:Copies the top item below the second item`,
    run: ({ stack }) => { const [a, b] = popN(stack, 2); stack.push(b, a, b); } },

  0x7e: { name: 'OP_CAT', category: 'disabled', reads: 0, description: describe.disabled },
  0x7f: { name: 'OP_SUBSTR', category: 'disabled', reads: 0, description: describe.disabled },
  0x80: { name: 'OP_LEFT', category: 'disabled', reads: 0, description: describe.disabled },
  0x81: { name: 'OP_RIGHT', category: 'disabled', reads: 0, description: describe.disabled },
  0x82: { name: 'OP_SIZE', category: 'stack', reads: 1, removes: 0,
    description: $localize`:@@script-debugger.op.size:Pushes the size in bytes of the top item`,
    run: ({ stack }) => { stack.push(encodeNum(peek(stack).length / 2)); } },
  0x83: { name: 'OP_INVERT', category: 'disabled', reads: 0, description: describe.disabled },
  0x84: { name: 'OP_AND', category: 'disabled', reads: 0, description: describe.disabled },
  0x85: { name: 'OP_OR', category: 'disabled', reads: 0, description: describe.disabled },
  0x86: { name: 'OP_XOR', category: 'disabled', reads: 0, description: describe.disabled },
  0x87: { name: 'OP_EQUAL', category: 'compare', reads: 2, run: equal,
    description: $localize`:@@script-debugger.op.equal:Pops the top two items and pushes true if they are equal, false otherwise` },
  0x88: { name: 'OP_EQUALVERIFY', category: 'compare', reads: 2, run: andVerify(equal),
    description: $localize`:@@script-debugger.op.equalverify:Pops the top two items and checks they are equal. The transaction is invalid if they are not` },
  0x89: { name: 'OP_RESERVED1', category: 'invalid', reads: 0, description: describe.invalid },
  0x8a: { name: 'OP_RESERVED2', category: 'invalid', reads: 0, description: describe.invalid },

  0x8b: { name: 'OP_1ADD', category: 'arith', reads: 1, run: unary(a => a + 1),
    description: $localize`:@@script-debugger.op.1add:Adds 1 to the top item` },
  0x8c: { name: 'OP_1SUB', category: 'arith', reads: 1, run: unary(a => a - 1),
    description: $localize`:@@script-debugger.op.1sub:Subtracts 1 from the top item` },
  0x8d: { name: 'OP_2MUL', category: 'disabled', reads: 0, description: describe.disabled },
  0x8e: { name: 'OP_2DIV', category: 'disabled', reads: 0, description: describe.disabled },
  0x8f: { name: 'OP_NEGATE', category: 'arith', reads: 1, run: unary(a => -a),
    description: $localize`:@@script-debugger.op.negate:Flips the sign of the top item` },
  0x90: { name: 'OP_ABS', category: 'arith', reads: 1, run: unary(Math.abs),
    description: $localize`:@@script-debugger.op.abs:Makes the top item positive` },
  0x91: { name: 'OP_NOT', category: 'arith', reads: 1, run: unary(a => a === 0 ? 1 : 0),
    description: $localize`:@@script-debugger.op.not:Turns 0 into 1, and any other number into 0` },
  0x92: { name: 'OP_0NOTEQUAL', category: 'arith', reads: 1, run: unary(a => a !== 0 ? 1 : 0),
    description: $localize`:@@script-debugger.op.0notequal:Turns 0 into 0, and any other number into 1` },
  0x93: { name: 'OP_ADD', category: 'arith', reads: 2, run: binary((a, b) => a + b),
    description: $localize`:@@script-debugger.op.add:Adds the top two items` },
  0x94: { name: 'OP_SUB', category: 'arith', reads: 2, run: binary((a, b) => a - b),
    description: $localize`:@@script-debugger.op.sub:Subtracts the top item from the second item` },
  0x95: { name: 'OP_MUL', category: 'disabled', reads: 0, description: describe.disabled },
  0x96: { name: 'OP_DIV', category: 'disabled', reads: 0, description: describe.disabled },
  0x97: { name: 'OP_MOD', category: 'disabled', reads: 0, description: describe.disabled },
  0x98: { name: 'OP_LSHIFT', category: 'disabled', reads: 0, description: describe.disabled },
  0x99: { name: 'OP_RSHIFT', category: 'disabled', reads: 0, description: describe.disabled },
  0x9a: { name: 'OP_BOOLAND', category: 'arith', reads: 2, run: binary((a, b) => a !== 0 && b !== 0 ? 1 : 0),
    description: $localize`:@@script-debugger.op.booland:Pushes 1 if both top items are not zero, 0 otherwise` },
  0x9b: { name: 'OP_BOOLOR', category: 'arith', reads: 2, run: binary((a, b) => a !== 0 || b !== 0 ? 1 : 0),
    description: $localize`:@@script-debugger.op.boolor:Pushes 1 if either top item is not zero, 0 otherwise` },
  0x9c: { name: 'OP_NUMEQUAL', category: 'compare', reads: 2, run: binary((a, b) => a === b ? 1 : 0),
    description: $localize`:@@script-debugger.op.numequal:Pushes 1 if the top two numbers are equal, 0 otherwise` },
  0x9d: { name: 'OP_NUMEQUALVERIFY', category: 'compare', reads: 2, run: andVerify(binary((a, b) => a === b ? 1 : 0)),
    description: $localize`:@@script-debugger.op.numequalverify:Checks the top two numbers are equal. The transaction is invalid if they are not` },
  0x9e: { name: 'OP_NUMNOTEQUAL', category: 'compare', reads: 2, run: binary((a, b) => a !== b ? 1 : 0),
    description: $localize`:@@script-debugger.op.numnotequal:Pushes 1 if the top two numbers are not equal, 0 otherwise` },
  0x9f: { name: 'OP_LESSTHAN', category: 'compare', reads: 2, run: binary((a, b) => a < b ? 1 : 0),
    description: $localize`:@@script-debugger.op.lessthan:Pushes 1 if the second item is less than the top item` },
  0xa0: { name: 'OP_GREATERTHAN', category: 'compare', reads: 2, run: binary((a, b) => a > b ? 1 : 0),
    description: $localize`:@@script-debugger.op.greaterthan:Pushes 1 if the second item is greater than the top item` },
  0xa1: { name: 'OP_LESSTHANOREQUAL', category: 'compare', reads: 2, run: binary((a, b) => a <= b ? 1 : 0),
    description: $localize`:@@script-debugger.op.lessthanorequal:Pushes 1 if the second item is less than or equal to the top item` },
  0xa2: { name: 'OP_GREATERTHANOREQUAL', category: 'compare', reads: 2, run: binary((a, b) => a >= b ? 1 : 0),
    description: $localize`:@@script-debugger.op.greaterthanorequal:Pushes 1 if the second item is greater than or equal to the top item` },
  0xa3: { name: 'OP_MIN', category: 'arith', reads: 2, run: binary(Math.min),
    description: $localize`:@@script-debugger.op.min:Keeps the smaller of the top two items` },
  0xa4: { name: 'OP_MAX', category: 'arith', reads: 2, run: binary(Math.max),
    description: $localize`:@@script-debugger.op.max:Keeps the larger of the top two items` },
  0xa5: { name: 'OP_WITHIN', category: 'compare', reads: 3,
    description: $localize`:@@script-debugger.op.within:Pushes 1 if the third item is between the second (included) and the top item (excluded)`,
    run: ({ stack }) => { const [x, min, max] = popN(stack, 3).map(decodeNum); stack.push(encodeNum(x >= min && x < max ? 1 : 0)); } },

  0xa6: { name: 'OP_RIPEMD160', category: 'crypto', reads: 1,
    description: $localize`:@@script-debugger.op.ripemd160:Replaces the top item with its RIPEMD-160 hash`,
    run: ({ stack }) => { stack.push(hashHex(ripemd160, pop(stack))); } },
  0xa7: { name: 'OP_SHA1', category: 'crypto', reads: 1,
    description: $localize`:@@script-debugger.op.sha1:Replaces the top item with its SHA-1 hash`,
    run: ({ stack }) => { stack.push(hashHex(sha1, pop(stack))); } },
  0xa8: { name: 'OP_SHA256', category: 'crypto', reads: 1,
    description: $localize`:@@script-debugger.op.sha256:Replaces the top item with its SHA-256 hash`,
    run: ({ stack }) => { stack.push(hashHex(sha256, pop(stack))); } },
  0xa9: { name: 'OP_HASH160', category: 'crypto', reads: 1,
    description: $localize`:@@script-debugger.op.hash160:Replaces the top item with its HASH160 (SHA-256, then RIPEMD-160)`,
    run: ({ stack }) => { stack.push(hashHex(data => ripemd160(sha256(data)), pop(stack))); } },
  0xaa: { name: 'OP_HASH256', category: 'crypto', reads: 1,
    description: $localize`:@@script-debugger.op.hash256:Replaces the top item with its double SHA-256 hash`,
    run: ({ stack }) => { stack.push(hashHex(data => sha256(sha256(data)), pop(stack))); } },
  [OP_CODESEPARATOR]: { name: 'OP_CODESEPARATOR', category: 'crypto', reads: 0, run: nothing,
    description: $localize`:@@script-debugger.op.codeseparator:Marks where the signed part of the script starts` },
  0xac: { name: 'OP_CHECKSIG', category: 'crypto', reads: 2, run: checksig,
    description: $localize`:@@script-debugger.op.checksig:Pops a public key and a signature, and pushes true if the signature is valid for this transaction` },
  0xad: { name: 'OP_CHECKSIGVERIFY', category: 'crypto', reads: 2, run: andVerify(checksig),
    description: $localize`:@@script-debugger.op.checksigverify:Checks the signature against the public key. The transaction is invalid if it does not match` },
  0xae: { name: 'OP_CHECKMULTISIG', category: 'crypto', reads: multisigReads,
    description: $localize`:@@script-debugger.op.checkmultisig:Checks m signatures against n public keys, and pushes true if they all match`,
    run: ctx => { ctx.stack.push(multisig(ctx)); } },
  0xaf: { name: 'OP_CHECKMULTISIGVERIFY', category: 'crypto', reads: multisigReads,
    description: $localize`:@@script-debugger.op.checkmultisigverify:Checks m signatures against n public keys. The transaction is invalid if they do not all match`,
    run: ctx => verify(multisig(ctx)) },

  0xb1: { name: 'OP_CLTV', category: 'locktime', reads: 1, removes: 0, run: checkLockTime,
    description: $localize`:@@script-debugger.op.cltv:Checks the transaction's locktime has reached the top item (a block height or time)` },
  0xb2: { name: 'OP_CSV', category: 'locktime', reads: 1, removes: 0, run: checkSequence,
    description: $localize`:@@script-debugger.op.csv:Checks the input has waited at least the top item (blocks or time) since its output was confirmed` },
  0xba: { name: 'OP_CHECKSIGADD', category: 'crypto', reads: 3,
    description: $localize`:@@script-debugger.op.checksigadd:Pops a public key, a number and a signature, and pushes the number plus 1 if the signature is valid`,
    run: ({ stack, tapscript, verifier }) => {
      if (!tapscript) {
        throw new ScriptError(errors.tapscriptOnly);
      }
      const [sig, n, pubkey] = popN(stack, 3);
      stack.push(encodeNum(decodeNum(n) + (verifier.checkSig(sig, pubkey) ? 1 : 0)));
    } },
  0xfd: { name: 'OP_PUBKEYHASH', category: 'invalid', reads: 0, description: describe.invalid },
  0xfe: { name: 'OP_PUBKEY', category: 'invalid', reads: 0, description: describe.invalid },
  0xff: { name: 'OP_INVALIDOPCODE', category: 'invalid', reads: 0,
    description: $localize`:@@script-debugger.op.invalidopcode:Invalid opcode. The script fails if it is executed` },
};

for (let n = 1; n <= 75; n++) {
  OPCODES[n] = { name: `OP_PUSHBYTES_${n}`, category: 'push', reads: 0, run: pushData, description: describe.pushbytes(n) };
}
for (let n = 1; n <= 16; n++) {
  OPCODES[0x50 + n] = { name: `OP_PUSHNUM_${n}`, category: 'push', reads: 0, run: pushNum(n), description: describe.pushnum(n) };
}
for (const n of [1, 4, 5, 6, 7, 8, 9, 10]) {
  OPCODES[0xaf + n] = { name: `OP_NOP${n}`, category: 'flow', reads: 0, run: nothing, description: describe.nop };
}
for (let code = 0xbb; code <= 0xfc; code++) {
  OPCODES[code] = { name: `OP_RETURN_${code}`, category: 'invalid', reads: 0, description: describe.invalid };
}

export function isOpSuccess(code: number): boolean {
  return code === 80 || code === 98 || (code >= 126 && code <= 129) || (code >= 131 && code <= 134)
    || code === 137 || code === 138 || code === 141 || code === 142 || (code >= 149 && code <= 153)
    || (code >= 187 && code <= 254);
}

// stops after MAX_OPS + 1 ops: a script that long is over the debugger's budget anyway (see withinBudget)
export function parseScript(hex: string, section: ScriptSection): ScriptOp[] {
  const buf = hexStringToUint8Array(hex);
  const ops: ScriptOp[] = [];
  let i = 0;
  while (i < buf.length && ops.length <= MAX_OPS) {
    const start = i;
    const code = buf[i++];
    const op: ScriptOp = { code, name: OPCODES[code].name, section };
    if (code >= 0x01 && code <= 0x4e) {
      let length = code;
      if (code === 0x4c) {
        length = buf[i];
        i += 1;
      } else if (code === 0x4d) {
        length = buf[i] | (buf[i + 1] << 8);
        i += 2;
      } else if (code === 0x4e) {
        length = (buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24)) >>> 0;
        i += 4;
      }
      if (!(i + length <= buf.length)) { // also catches a missing PUSHDATA length (NaN)
        op.error = errors.truncated;
        op.prefix = uint8ArrayToHexString(buf.slice(start));
        ops.push(op);
        break;
      }
      op.prefix = uint8ArrayToHexString(buf.slice(start, i));
      op.data = uint8ArrayToHexString(buf.slice(i, i + length));
      i += length;
    } else {
      op.prefix = uint8ArrayToHexString(buf.slice(start, i));
      if (code === 0x00) {
        op.data = '';
      }
    }
    ops.push(op);
  }
  return ops;
}

export function witnessOp(data: string, section: ScriptSection = 'witness'): ScriptOp {
  return { code: null, name: '', data, section };
}

export const pushLabels = {
  signature: $localize`:@@script-debugger.label.signature:Signature`,
  publicKey: $localize`:@@script-debugger.label.public-key:Public key`,
  publicKeyHash: $localize`:@@script-debugger.label.public-key-hash:Public key hash`,
  scriptHash: $localize`:@@script-debugger.label.script-hash:Script hash`,
  redeemScript: $localize`:@@script-debugger.label.redeem-script:Redeem script`,
  hash: $localize`:@@script-debugger.label.hash:Hash`,
};

export const HASH_OPS = [0xa6, 0xa7, 0xa8, 0xa9, 0xaa]; // RIPEMD160, SHA1, SHA256, HASH160, HASH256

const SIG_OPS = [0xac, 0xad, 0xba]; // CHECKSIG, CHECKSIGVERIFY, CHECKSIGADD

const MAX_POINT_CHECKS = 1000;

// isPoint for a key-shaped push (data), remembered per value in checked. Past MAX_POINT_CHECKS distinct values it
// answers false without checking, so a script full of key-shaped pushes can't block the page
function isPointCached(data: string, checked: Map<string, boolean>): boolean {
  let result = checked.get(data);
  if (result === undefined) {
    if (checked.size >= MAX_POINT_CHECKS) {
      return false;
    }
    result = isPoint(data);
    checked.set(data, result);
  }
  return result;
}

function labelPushes(program: ScriptProgram): ScriptProgram {
  if (!withinBudget(program)) {
    return program;
  }
  const checked = new Map<string, boolean>();
  program.ops.forEach((op, i) => {
    const data = op.data;
    if (op.label || !data) {
      return;
    }
    if (isDERSig(data) || (program.tapscript && op.code === null && (data.length === 128 || data.length === 130))) {
      op.label = pushLabels.signature;
    } else if (((data.length === 66 || data.length === 130) && isPointCached(data, checked))
      || (program.tapscript && data.length === 64 && SIG_OPS.includes(program.ops[i + 1]?.code))) {
      op.label = pushLabels.publicKey;
    } else if (HASH_OPS.includes(program.ops[i - 1]?.code)) {
      op.label = pushLabels.hash; // the value a hash is compared against: HASH160 <h> EQUAL
    }
  });
  return program;
}

const P2WPKH = /^0014[0-9a-f]{40}$/;
const P2WSH = /^0020[0-9a-f]{64}$/;

// whether segwitOps builds this witness program
function hasSegwitScript(program: string, witness: string[]): boolean {
  return (P2WPKH.test(program) && witness.length === 2) || (P2WSH.test(program) && witness.length > 0);
}

// witness program (0014<hash> / 0020<hash>) from a native scriptPubKey or a nested P2SH redeem script
function segwitOps(program: string, witness: string[], inner: ScriptSection): ScriptOp[] | null {
  if (P2WPKH.test(program) && witness.length === 2) {
    const template = parseScript('76a914' + program.slice(4) + '88ac', 'template');
    template[2].inner = inner;
    template[2].label = pushLabels.publicKeyHash;
    return [...witness.map(item => witnessOp(item)), ...template];
  }
  if (P2WSH.test(program) && witness.length) {
    return [
      ...witness.slice(0, -1).map(item => witnessOp(item)),
      ...parseScript(witness[witness.length - 1], 'witnessscript'),
    ];
  }
  return null;
}

// Every step keeps a copy of the main and alt stacks. ScriptVM.run() counts the entries those copies hold and stops
// with BudgetExceeded past this many (the debugger then says the script is too large), so a giant script (hundreds of
// thousands of NOPs over a full stack, or thousands of witness items before an OP_SUCCESS) can't exhaust the browser's
// memory, while big scripts with small stacks (BitVM-style, 10,000+ ops) still open.
const MAX_SNAPSHOT_ENTRIES = 5_000_000;
// parsing stops past this many ops (or witness items), so a huge script isn't built just to be rejected
const MAX_OPS = 100_000;

export class BudgetExceeded extends Error {}

// cheap check before running: within the parse ceiling. The real budget is enforced while running
export function withinBudget(program: ScriptProgram): boolean {
  return !program.tooLarge && program.ops.length <= MAX_OPS;
}

export function buildProgram(vin: Vin): ScriptProgram | null {
  const prevout = vin.prevout;
  if (vin.is_coinbase || vin.is_pegin || !prevout) {
    return null;
  }
  const witness = vin.witness || [];
  // each witness item is a step too: that many is over budget, so don't build them
  if (witness.length > MAX_OPS) {
    return { ops: [], tapscript: false, tooLarge: true };
  }
  const scriptsig = parseScript(vin.scriptsig || '', 'scriptsig');
  const spk = parseScript(prevout.scriptpubkey, 'scriptpubkey');
  switch (prevout.scriptpubkey_type) {
    case 'unknown': // bare custom scripts (hashlocks, puzzles): electrs calls them unknown, Core-backed setups nonstandard
    case 'nonstandard':
      if (isWitnessProgram(prevout.scriptpubkey)) {
        return null; // a future segwit version: spent without running any script
      }
      return labelPushes({ ops: [...scriptsig, ...spk], tapscript: false });
    case 'p2pk':
    case 'multisig':
      return labelPushes({ ops: [...scriptsig, ...spk], tapscript: false });
    case 'p2pkh':
      spk[2].label = pushLabels.publicKeyHash;
      return labelPushes({ ops: [...scriptsig, ...spk], tapscript: false });
    case 'p2sh': {
      const redeem = scriptsig[scriptsig.length - 1];
      if (redeem?.data === undefined) {
        return null;
      }
      redeem.label = pushLabels.redeemScript;
      spk[1].label = pushLabels.scriptHash;
      // decided by the redeem script's shape, not the witness: a witness program is nested segwit even with an empty
      // witness (segwitOps rejects future versions, which run no script, and v0 without its witness items)
      const rest = isWitnessProgram(redeem.data)
        ? segwitOps(redeem.data, witness, 'redeemscript')
        : witness.length ? null : parseScript(redeem.data, 'redeemscript');
      return rest && labelPushes({ ops: [...scriptsig, ...spk, ...rest], tapscript: false, emptyRedeem: !rest.length || undefined });
    }
    case 'v0_p2wpkh':
    case 'v0_p2wsh': {
      const ops = segwitOps(prevout.scriptpubkey, witness, 'scriptpubkey');
      return ops && labelPushes({ ops, tapscript: false });
    }
    case 'v1_p2tr': {
      const taproot = vin.taprootInfo ?? parseTaproot(witness);
      if (taproot?.scriptPath?.leafVersion !== 0xc0) {
        return null;
      }
      return labelPushes({
        ops: [...taproot.stack.map(item => witnessOp(item)), ...parseScript(taproot.scriptPath.script, 'tapscript')],
        tapscript: true,
      });
    }
  }
  return null;
}

export interface PreviewChip {
  name: string;
  category: OpCategory;
  unlocking: boolean;
  startsLocking: boolean;
}

export interface ScriptPreview {
  chips: PreviewChip[];
  total: number;
}

function isUnlocking(op: ScriptOp): boolean {
  return op.section === 'scriptsig' || op.section === 'witness';
}

function previewChip(op: ScriptOp, previous: ScriptOp | undefined): PreviewChip {
  const unlocking = isUnlocking(op);
  const startsLocking = !unlocking && !!previous && isUnlocking(previous);
  if (op.code !== null && (op.code === 0x00 || op.code > 0x4e)) {
    return { name: op.name.replace(/^OP_/, ''), category: OPCODES[op.code].category, unlocking, startsLocking };
  }
  return { name: op.label || sizeLabel((op.data ?? '').length / 2), category: 'push', unlocking, startsLocking };
}

function sizeLabel(bytes: number): string {
  if (!bytes) {
    return $localize`:@@script-debugger.empty:empty`;
  }
  return bytes === 1 ? $localize`:@@script-debugger.byte:1 byte` : $localize`:@@script-debugger.bytes:${bytes}:count: bytes`;
}

// The first maxChips ops of vin's program as named chips, and how many ops it has in total. Null when vin has no program
export function scriptPreview(vin: Vin, maxChips: number): ScriptPreview | null {
  const program = buildProgram(vin);
  if (!program) {
    return null;
  }
  const chips = program.ops.slice(0, maxChips).map((op, i) => previewChip(op, program.ops[i - 1]));
  return { chips, total: program.ops.length };
}

// buildProgram's cases from the input's shape alone, parsing at most a P2SH scriptSig, so the transaction page can mark
// every debuggable input cheaply; the program is built only for the input opened in the debugger
export function isDebuggable(vin: Vin): boolean {
  const prevout = vin.prevout;
  if (vin.is_coinbase || vin.is_pegin || !prevout) {
    return false;
  }
  const witness = vin.witness || [];
  switch (prevout.scriptpubkey_type) {
    case 'unknown':
    case 'nonstandard':
      return !isWitnessProgram(prevout.scriptpubkey);
    case 'p2pk':
    case 'multisig':
    case 'p2pkh':
      return true;
    case 'p2sh': {
      const scriptsig = parseScript(vin.scriptsig || '', 'scriptsig');
      const redeem = scriptsig[scriptsig.length - 1]?.data;
      if (redeem === undefined) {
        return false;
      }
      return isWitnessProgram(redeem) ? hasSegwitScript(redeem, witness) : !witness.length;
    }
    case 'v0_p2wpkh':
    case 'v0_p2wsh':
      return hasSegwitScript(prevout.scriptpubkey, witness);
    case 'v1_p2tr':
      return (vin.taprootInfo ?? parseTaproot(witness))?.scriptPath?.leafVersion === 0xc0;
  }
  return false;
}

// a P2SH or nested segwit handover: the script after ScriptPubKey runs on a new stack.
// Nested P2SH-P2WSH with no witness arguments goes from ScriptPubKey straight to the witness script
export function isHandover(prev: ScriptSection | undefined, section: ScriptSection): boolean {
  return prev === 'scriptpubkey' && (section === 'redeemscript' || section === 'witness' || section === 'witnessscript');
}

export interface Step {
  opIndex: number | null; // null for steps that aren't a block: the BIP16 handover / nested segwit reset, and the final step
  stack: string[]; // stack and alt are copies taken before the step
  alt: string[];
  reads: number; // top items about to be used (white stroke)
  pushes: string[]; // items about to be added (faded)
  altReads: number;
  altPushes: string[];
  notExecuted?: boolean;
  error?: string;
  result?: 'valid' | 'invalid' | 'unverified'; // unverified: ended true, but with a signature that couldn't be checked
  opSuccess?: boolean;
  sigAssumed?: boolean;
}

// how many top items an op reads; if the stack is too short to tell, let the op itself report why it fails
function readsOf(def: OpcodeDef, stack: string[]): number {
  if (typeof def.reads === 'number') {
    return def.reads;
  }
  try {
    return Math.max(1, def.reads(stack)); // a negative PICK / ROLL depth still reads the depth itself
  } catch {
    return stack.length;
  }
}

function commonPrefix(a: string[], b: string[]): number {
  let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) {
    k++;
  }
  return k;
}

export class ScriptVM {
  private steps: Step[] = [];
  private stack: string[] = [];
  private alt: string[] = [];
  private afterScriptSig: string[] = [];
  private entries = 0; // stack items held by all snapshots so far (see MAX_SNAPSHOT_ENTRIES)
  private ops: ScriptOp[] = [];
  private txChecker: SigChecker | null = null;
  private currentOpIndex = 0;
  private sectionStartIndex = 0;
  private lastCodeSeparatorIndex = NO_CODE_SEPARATOR;
  private scriptCodeOpIndex = NO_OP_INDEX;
  private opScriptCode = '';
  private opCount = 0;
  private unverified = false;
  private readonly verifier: SigVerifier = {
    checkSig: (sig, pubkey, opSigs) => this.checkSig(sig, pubkey, opSigs),
    countOps: count => this.countOps(count),
  };

  run({ ops, tapscript, emptyRedeem }: ScriptProgram, txChecker: SigChecker | null = null): Step[] {
    this.steps = [];
    this.stack = [];
    this.alt = [];
    this.afterScriptSig = [];
    this.entries = 0;
    this.ops = ops;
    this.txChecker = txChecker;
    this.scriptCodeOpIndex = NO_OP_INDEX;
    this.unverified = false;
    const exec = new ConditionStack();
    const opSuccessAt = tapscript ? ops.findIndex(op => op.code !== null && isOpSuccess(op.code)) : -1;

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      const prev = ops[i - 1]?.section;
      if (op.section !== prev) {
        if (exec.length) {
          return this.end(false, errors.unbalanced);
        }
        if (prev === 'scriptsig') {
          this.afterScriptSig = [...this.stack];
        }
        if (isHandover(prev, op.section) && !this.handOver(op.section === 'redeemscript')) {
          return this.end(false, errors.endFalse);
        }
        this.alt = []; // one alt stack per script run
        this.sectionStartIndex = i;
        this.lastCodeSeparatorIndex = NO_CODE_SEPARATOR;
        this.opCount = 0;
        if (!tapscript && op.code !== null && this.sectionBytes(i) > MAX_SCRIPT_BYTES) {
          return this.end(false, errors.scriptSize);
        }
        if (op.section === 'tapscript' && opSuccessAt !== -1) {
          this.steps.push({ ...this.snapshot(opSuccessAt), result: 'valid', opSuccess: true });
          return this.steps;
        }
        if (op.section === 'tapscript' && this.stack.length > MAX_STACK) {
          return this.end(false, errors.stackLimit);
        }
      }

      const step = this.snapshot(i);
      this.steps.push(step);
      this.currentOpIndex = i;
      const stack = this.stack;
      const alt = this.alt;
      let removed = 0;
      try {
        if (op.error) {
          throw new ScriptError(op.error);
        }
        if (op.data?.length > 2 * MAX_ITEM_BYTES && opSuccessAt === -1) {
          throw new ScriptError(errors.itemSize);
        }
        if (op.code === null) {
          stack.push(op.data);
        } else {
          if (!tapscript && op.code > OP_16) {
            this.countOps(1);
          }
          const def = OPCODES[op.code];
          const executing = exec.allTrue;
          if (def.category === 'disabled') {
            throw new ScriptError(errors.disabled);
          }
          if (executing || def.flow) {
            if (!def.run) {
              throw new ScriptError(errors.invalid);
            }
            if (executing) {
              step.reads = readsOf(def, stack);
              removed = def.removes ?? step.reads;
            }
            // a nested IF / ELSE / ENDIF inside a branch that's already off only tracks nesting: show it as not executed
            const outerOn = op.code === OP_ELSE || op.code === OP_ENDIF ? exec.outerTrue : executing;
            if (def.flow && !outerOn) {
              step.notExecuted = true;
            }
            def.run({ stack, alt, exec, op, executing, tapscript, verifier: this.verifier, txChecker });
            if (executing && op.code === OP_CODESEPARATOR) {
              this.lastCodeSeparatorIndex = i;
            }
          } else {
            step.notExecuted = true;
          }
          if (stack.length + alt.length > MAX_STACK) {
            throw new ScriptError(errors.stackLimit);
          }
        }
      } catch (e) {
        if (!(e instanceof ScriptError)) {
          throw e;
        }
        step.error = e.message;
        step.result = 'invalid';
        return this.steps;
      }
      this.diff(step, removed);
    }

    if (exec.length) {
      return this.end(false, errors.unbalanced);
    }
    // an empty redeem script has no op to start its section, but BIP16 still reruns: hand over, then run nothing
    if (emptyRedeem && !this.handOver(true)) {
      return this.end(false, errors.endFalse);
    }
    // segwit and tapscript require exactly one item left (CLEANSTACK is consensus there), even with no witness arguments
    const stack = this.stack;
    const witnessRun = ops.some(op => op.section === 'witness' || op.section === 'witnessscript' || op.section === 'tapscript');
    const valid = witnessRun ? stack.length === 1 && castToBool(stack[0]) : stack.length > 0 && castToBool(stack[stack.length - 1]);
    return this.end(valid, valid ? undefined : errors.endFalse);
  }

  // Checks sig against pubkey with the checker. opSigs are all the signatures the running op takes (CHECKMULTISIG).
  // When the checker is missing or can't tell, a non-empty signature counts as valid (the tooltip says so): exact for
  // standard spends (NULLFAIL), but a mined spend that relies on a failing non-empty signature shows the wrong path
  private checkSig(sig: string, pubkey: string, opSigs: string[] = [sig]): boolean {
    const version = sigVersion(this.ops[this.currentOpIndex].section);
    if (version === 'tapscript' && pubkey === '') {
      throw new ScriptError(errors.pubkeyEmpty);
    }
    if (sig === '') {
      return false;
    }
    const unknownKeyType = version === 'tapscript' && pubkey.length !== TAPSCRIPT_PUBKEY_HEX_LENGTH;
    let valid: SigResult = null;
    if (this.txChecker && !unknownKeyType) {
      valid = this.txChecker.check({
        sig,
        pubkey,
        version,
        scriptCode: this.scriptCode(version, opSigs),
        tapscriptCodeSeparator: this.tapscriptCodeSeparator(),
      });
    }
    if (valid === null) {
      this.steps[this.steps.length - 1].sigAssumed = true;
      this.unverified ||= !unknownKeyType; // consensus accepts any signature for an unknown key type
      return true;
    }
    if (!valid && version === 'tapscript') {
      throw new ScriptError(errors.sigInvalid);
    }
    return valid;
  }

  // The script the running op's signatures commit to, built once per op: it is the same for every key
  // CHECKMULTISIG tries. opSigs are all the signatures that op takes
  private scriptCode(version: SigVersion, opSigs: string[]): string {
    if (this.scriptCodeOpIndex !== this.currentOpIndex) {
      this.scriptCodeOpIndex = this.currentOpIndex;
      this.opScriptCode = this.buildScriptCode(version, opSigs);
    }
    return this.opScriptCode;
  }

  // The running section from its last executed OP_CODESEPARATOR. The base version also drops every OP_CODESEPARATOR
  // and every push of one of opSigs (FindAndDelete). Tapscript commits to its leaf instead
  private buildScriptCode(version: SigVersion, opSigs: string[]): string {
    if (version === 'tapscript') {
      return '';
    }
    const section = this.ops[this.currentOpIndex].section;
    const deletedPushes = version === 'base' ? opSigs.map(pushOf) : [];
    const start = Math.max(this.sectionStartIndex, this.lastCodeSeparatorIndex + 1);
    let code = '';
    for (let i = start; this.ops[i]?.section === section; i++) {
      const bytes = (this.ops[i].prefix ?? '') + (this.ops[i].data ?? '');
      if (version !== 'base' || (this.ops[i].code !== OP_CODESEPARATOR && !deletedPushes.includes(bytes))) {
        code += bytes;
      }
    }
    return code;
  }

  private countOps(count: number): void {
    this.opCount += count;
    if (this.opCount > MAX_SCRIPT_OPS) {
      throw new ScriptError(errors.opCount);
    }
  }

  private sectionBytes(start: number): number {
    const section = this.ops[start].section;
    let hexChars = 0;
    for (let i = start; this.ops[i]?.section === section; i++) {
      hexChars += (this.ops[i].prefix ?? '').length + (this.ops[i].data ?? '').length;
    }
    return hexChars / 2;
  }

  private tapscriptCodeSeparator(): number {
    return this.lastCodeSeparatorIndex === NO_CODE_SEPARATOR
      ? TAPSCRIPT_NO_CODE_SEPARATOR
      : this.lastCodeSeparatorIndex - this.sectionStartIndex;
  }

  private snapshot(opIndex: number | null): Step {
    this.entries += this.stack.length + this.alt.length;
    if (this.entries > MAX_SNAPSHOT_ENTRIES) {
      throw new BudgetExceeded();
    }
    return { opIndex, stack: [...this.stack], alt: [...this.alt], reads: 0, pushes: [], altReads: 0, altPushes: [] };
  }

  private diff(step: Step, removed = 0): void {
    const k = Math.min(commonPrefix(step.stack, this.stack), step.stack.length - removed);
    step.reads = Math.max(step.reads, step.stack.length - k);
    step.pushes = this.stack.slice(k);
    const ka = commonPrefix(step.alt, this.alt);
    step.altReads = step.alt.length - ka;
    step.altPushes = this.alt.slice(ka);
  }

  private end(valid: boolean, error?: string): Step[] {
    const validResult = this.unverified ? 'unverified' : 'valid';
    this.steps.push({ ...this.snapshot(null), result: valid ? validResult : 'invalid', error });
    return this.steps;
  }

  // BIP16: rerun from the stack left by scriptSig, minus the redeem script; nested segwit starts from the witness instead.
  // False when ScriptPubKey didn't end true, so the run fails before the handover
  private handOver(toRedeem: boolean): boolean {
    if (!this.stack.length || !castToBool(this.stack[this.stack.length - 1])) {
      return false;
    }
    const step = this.snapshot(null);
    this.stack = toRedeem ? this.afterScriptSig.slice(0, -1) : [];
    this.alt = [];
    this.diff(step);
    this.steps.push(step);
    return true;
  }
}
