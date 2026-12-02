import { OpCategory, OPCODES, ScriptOp } from '@app/shared/script-vm';

export interface Segment {
  x: number;
  y: number;
  width: number;
  text: string;
  textW?: number;
  kind: 'prefix' | 'data' | 'elided' | 'empty';
}

export interface HexBlock {
  ops: number[];
  x: number;
  y: number;
  width: number;
  height: number;
  category: OpCategory;
  segments: Segment[];
}

export interface HexMetrics {
  left: number;
  bytesPerRow: number;
  cellW: number;
  rowH: number;
  segH: number;
  emptyW: number;
}

export interface HexSection {
  blocks: HexBlock[];
  next: number;
  bottom: number;
  right: number;
}

interface HexCursor {
  col: number;
  y: number;
}

export const HEX_GAP = 2;
export const HEX_CHARS_PER_BYTE = 3;
export const HEX_EMPTY_LABEL = $localize`:@@script-debugger.empty:empty`;
const HEX_MAX_ROWS = 8;
const HEX_HEAD_ROWS = 4;
const HEX_TAIL_ROWS = 2;
const HEX_ITEM_GAP_RATIO = 1 / 3;

// Lays out one section of ops, from ops[start] at y = top, as rows of metrics.bytesPerRow bytes: scripts run on from one
// op to the next, witness items take their own rows. groupAt(i) gives the op indices drawn as one block starting at op i
export function layoutHexSection(ops: ScriptOp[], start: number, top: number, groupAt: (i: number) => number[], metrics: HexMetrics): HexSection {
  const section = ops[start].section;
  const cursor: HexCursor = { col: 0, y: top };
  const blocks: HexBlock[] = [];
  let i = start;
  let right = 0;
  while (i < ops.length && ops[i].section === section) {
    const op = ops[i];
    const indices = groupAt(i);
    const segments: Segment[] = [];
    if (indices.length > 1) {
      flowBlob(indices.map(index => (ops[index].prefix ?? '') + (ops[index].data ?? '')).join(''), 'data', cursor, segments, metrics);
    } else if (op.code === null) {
      startRow(cursor, metrics);
      if (i > start) {
        cursor.y += Math.round(metrics.rowH * HEX_ITEM_GAP_RATIO);
      }
      if (op.data) {
        flowBlob(op.data, 'data', cursor, segments, metrics);
      } else {
        segments.push({ x: metrics.left, y: cursor.y, width: metrics.emptyW, text: HEX_EMPTY_LABEL, kind: 'empty' });
      }
      cursor.col = metrics.bytesPerRow;
    } else {
      flowBlob(op.prefix ?? '', 'prefix', cursor, segments, metrics);
      if (op.data) {
        flowBlob(op.data, 'data', cursor, segments, metrics);
      }
    }
    if (segments.length) {
      const block = makeHexBlock(op, indices, segments, metrics);
      blocks.push(block);
      right = Math.max(right, block.x + block.width);
    }
    i += indices.length;
  }
  return { blocks, next: i, bottom: cursor.y + metrics.segH, right };
}

function makeHexBlock(op: ScriptOp, indices: number[], segments: Segment[], metrics: HexMetrics): HexBlock {
  const first = segments[0];
  const last = segments[segments.length - 1];
  let x = first.x;
  let right = 0;
  for (const segment of segments) {
    x = Math.min(x, segment.x);
    right = Math.max(right, segment.x + segment.width);
  }
  const category = op.code === null ? 'push' : OPCODES[op.code].category;
  return { ops: indices, x, y: first.y, width: right - x, height: last.y + metrics.segH - first.y, category, segments };
}

function startRow(cursor: HexCursor, metrics: HexMetrics): void {
  if (cursor.col > 0) {
    cursor.col = 0;
    cursor.y += metrics.rowH;
  }
}

// Adds the bytes of hex as segments from the cursor on. When they would take more than HEX_MAX_ROWS rows, only the first
// HEX_HEAD_ROWS and last HEX_TAIL_ROWS rows are kept, with a row in between that says how many bytes were left out
function flowBlob(hex: string, kind: 'prefix' | 'data', cursor: HexCursor, segments: Segment[], metrics: HexMetrics): void {
  const bytesPerRow = metrics.bytesPerRow;
  const bytes = Math.ceil(hex.length / 2);
  const startCol = cursor.col % bytesPerRow;
  if (Math.ceil((startCol + bytes) / bytesPerRow) <= HEX_MAX_ROWS) {
    flowBytes(hex, kind, cursor, segments, metrics);
    return;
  }
  const head = (bytesPerRow - startCol) % bytesPerRow + HEX_HEAD_ROWS * bytesPerRow;
  const tail = HEX_TAIL_ROWS * bytesPerRow;
  flowBytes(hex.slice(0, head * 2), kind, cursor, segments, metrics);
  startRow(cursor, metrics);
  segments.push({
    x: metrics.left,
    y: cursor.y,
    width: bytesPerRow * metrics.cellW - HEX_GAP,
    text: $localize`:@@script-debugger.hex-elided:… ${bytes - head - tail}:count: bytes …`,
    kind: 'elided',
  });
  cursor.col = bytesPerRow;
  flowBytes(hex.slice(-tail * 2), kind, cursor, segments, metrics);
}

function flowBytes(hex: string, kind: 'prefix' | 'data', cursor: HexCursor, segments: Segment[], metrics: HexMetrics): void {
  const cellW = metrics.cellW;
  let offset = 0;
  while (offset < hex.length) {
    if (cursor.col >= metrics.bytesPerRow) {
      startRow(cursor, metrics);
    }
    const count = Math.min(metrics.bytesPerRow - cursor.col, Math.ceil((hex.length - offset) / 2));
    segments.push({
      x: metrics.left + cursor.col * cellW,
      y: cursor.y,
      width: count * cellW - HEX_GAP,
      text: hex.slice(offset, offset + count * 2).replace(/(..)(?!$)/g, '$1 '),
      textW: count * cellW - cellW / HEX_CHARS_PER_BYTE,
      kind,
    });
    cursor.col += count;
    offset += count * 2;
  }
}
