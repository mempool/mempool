import { OP_ELSE, OP_ENDIF, OP_IF, OP_NOTIF, OpCategory, OPCODES, ScriptOp } from '@app/shared/script-vm';

export interface CodeLine {
  kind: 'section' | 'op' | 'data' | 'fold' | 'handover' | 'result';
  text: string;
  indent: number;
  opIndex?: number;
  category?: OpCategory;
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
  dataEnds: number;
  maxIndent: number;
  emptyLabel: string;
  foldLabel: (count: number) => string;
  innerLabel: (op: ScriptOp) => string | undefined;
}

const DATA_SLACK = 8;

// The lines of one section of ops, from ops[start]: one line per op, a single line for a folded run of not-executed
// ops, and the rows of a value expanded past its shortened form. options.groupAt(i) gives the ops drawn as one line at i,
// and options.dataEnds how many characters a shortened value keeps at each end
export function layoutCodeSection(ops: ScriptOp[], start: number, options: CodeOptions): CodeSection {
  const section = ops[start].section;
  const lines: CodeLine[] = [];
  let depth = 0;
  let i = start;
  while (i < ops.length && ops[i].section === section) {
    const op = ops[i];
    const group = options.groupAt(i);
    if (group.length > 1) {
      const indent = Math.min(depth, options.maxIndent);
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
    const indent = Math.min(level, options.maxIndent);
    const notExecuted = options.notExecuted.has(i);
    const data = op.data ?? '';
    const expandable = data.length > 2 * options.dataEnds + DATA_SLACK;
    const expanded = expandable && options.expandedData.has(i);
    const shortened = expandable && !expanded;
    lines.push({
      kind: 'op',
      text: op.code === null ? (data ? '' : options.emptyLabel) : op.name.replace(/^OP_/, ''),
      indent,
      opIndex: i,
      category: op.code === null ? 'push' : OPCODES[op.code].category,
      empty: op.code === null && !data,
      dataHead: expanded ? '' : shortened ? data.slice(0, options.dataEnds) : data,
      dataTail: shortened ? data.slice(-options.dataEnds) : '',
      expandable,
      expanded,
      label: op.label ?? options.innerLabel(op),
      notExecuted,
      foldStart: options.isFoldStart(i),
    });
    if (expanded) {
      for (let at = 0; at < data.length; at += options.charsPerRow) {
        lines.push({ kind: 'data', text: data.slice(at, at + options.charsPerRow), indent: indent + 1, opIndex: i, notExecuted });
      }
    }
    i++;
  }
  return { lines, next: i };
}
