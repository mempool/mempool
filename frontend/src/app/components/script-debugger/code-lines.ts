import { OP_ELSE, OP_ENDIF, OP_IF, OP_NOTIF, OpCategory, OPCODES, ScriptOp, ScriptSection } from '@app/shared/script-vm';

export interface CodeLine {
  kind: 'section' | 'op' | 'data' | 'fold' | 'handover' | 'result';
  text: string;
  indent: number;
  section?: ScriptSection;
  brace?: '{' | '}' | '{ … }' | '{ }';
  opIndex?: number;
  category?: OpCategory;
  bytes?: string;
  empty?: boolean;
  dataHead?: string;
  dataTail?: string;
  expandable?: boolean;
  expanded?: boolean;
  label?: string;
  notExecuted?: boolean;
  foldStart?: boolean;
  step?: number;
  valid?: boolean;
}

export interface CodeSection {
  lines: CodeLine[];
  next: number;
}

export interface CodeOptions {
  groupAt: (i: number) => number[];
  isFoldStart: (i: number) => boolean;
  notExecuted: Set<number>;
  expandedData: Set<number>;
  charsPerRow: number;
  lineChars: number;
  dataEnds: number;
  maxIndent: number;
  emptyLabel: string;
  foldLabel: (count: number) => string;
  innerLabel: (op: ScriptOp) => string | undefined;
}

const DATA_SLACK = 8;
const DATA_ENDS_MIN = 4;
const EXPAND_CHARS = 2;
const ICON_CHARS = 3;
const DATA_ROW_MIN = 16;
export const INDENT_CHARS = 2;
export const VISIBLE_INDENT = 2; // levels left in view before the current line's code when the pane scrolls sideways to it

// The lines of the section that starts at ops[start]. options.groupAt(i): the ops drawn as one line at i.
// options.dataEnds: how many characters a shortened value keeps at each end, fewer when its line is over options.lineChars
export function layoutCodeSection(ops: ScriptOp[], start: number, options: CodeOptions): CodeSection {
  const section = ops[start].section;
  const lines: CodeLine[] = [];
  let depth = 0;
  let i = start;
  while (i < ops.length && ops[i].section === section) {
    const op = ops[i];
    const group = options.groupAt(i);
    if (group.length > 1) {
      const indent = 1 + Math.min(depth, options.maxIndent);
      lines.push({ kind: 'fold', text: options.foldLabel(group.length), indent, opIndex: i, notExecuted: true });
      i += group.length;
      continue;
    }
    // IF / NOTIF / ELSE / ENDIF sit at the outer level, the ops between them one level in
    let level = depth;
    if (op.code === OP_ELSE) {
      level = Math.max(0, depth - 1);
    } else if (op.code === OP_ENDIF) {
      depth = Math.max(0, depth - 1);
      level = depth;
    }
    if (op.code === OP_IF || op.code === OP_NOTIF) {
      depth++;
    }
    const indent = 1 + Math.min(level, options.maxIndent);
    const notExecuted = options.notExecuted.has(i);
    const data = op.data ?? '';
    const text = op.code === null ? (data ? '' : options.emptyLabel) : op.name;
    const prefix = op.error ? op.prefix?.slice(0, 2) : op.prefix; // a truncated push has the whole rest of the script as its prefix
    const bytes = prefix?.replace(/^(..)(?=.)/, '$1 '); // OP_PUSHDATA: the opcode, then the length
    const label = op.label ?? options.innerLabel(op);
    const indentChars = Math.min(indent, VISIBLE_INDENT) * INDENT_CHARS;
    const usedChars = indentChars + (bytes ? bytes.length + 1 : 0) + (text ? text.length + 1 : 0) + EXPAND_CHARS + (label ? ICON_CHARS : 0);
    const dataChars = options.lineChars - usedChars;
    const dataEnds = Math.max(DATA_ENDS_MIN, Math.min(Math.floor(dataChars / 2), options.dataEnds));
    const expandable = data.length > Math.max(2 * dataEnds, Math.min(2 * dataEnds + DATA_SLACK, dataChars + EXPAND_CHARS));
    const expanded = expandable && options.expandedData.has(i);
    const shortened = expandable && !expanded;
    lines.push({
      kind: 'op',
      text,
      indent,
      opIndex: i,
      category: op.code === null ? 'push' : OPCODES[op.code].category,
      bytes,
      empty: op.code === null && !data,
      dataHead: expanded ? '' : shortened ? data.slice(0, dataEnds) : data,
      dataTail: shortened ? data.slice(-dataEnds) : '',
      expandable,
      expanded,
      label,
      notExecuted,
      foldStart: options.isFoldStart(i),
    });
    if (expanded) {
      const roomChars = Math.min(options.charsPerRow, options.lineChars - indentChars - INDENT_CHARS);
      const rowChars = Math.max(DATA_ROW_MIN, roomChars - roomChars % 2);
      for (let at = 0; at < data.length; at += rowChars) {
        lines.push({ kind: 'data', text: data.slice(at, at + rowChars), indent: indent + 1, opIndex: i, notExecuted });
      }
    }
    i++;
  }
  return { lines, next: i };
}
