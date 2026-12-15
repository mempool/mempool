import { AfterViewChecked, AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, HostBinding, Input, NgZone, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild } from '@angular/core';
import { Transaction } from '@interfaces/electrs.interface';
import { StorageService } from '@app/services/storage.service';
import { BudgetExceeded, buildProgram, HASH_OPS, isHandover, OpCategory, OPCODES, pushLabels, ScriptOp, ScriptProgram, ScriptSection, ScriptVM, Step, withinBudget } from '@app/shared/script-vm';
import { TxSigChecker } from '@app/shared/sighash';
import { HEX_CHARS_PER_BYTE, HEX_EMPTY_LABEL, HEX_GAP, layoutHexSection } from '@components/script-debugger/hex-layout';
import type { HexBlock, HexSection } from '@components/script-debugger/hex-layout';
import { INDENT_CHARS, VISIBLE_INDENT, layoutCodeSection } from '@components/script-debugger/code-lines';
import type { CodeLine } from '@components/script-debugger/code-lines';

interface Block extends HexBlock {
  notExecuted: boolean;
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

// the hover card of a code line: what it says, and the hovered element's place in the script pane
interface Card {
  tooltip: Tooltip;
  hex?: string;
  left: number;
  top: number;
  bottom: number;
}

// a stack value, and a key that only changes when the item does (its position from the bottom + its value),
// so a step only re-renders the items it changed instead of the whole stack
interface StackItem {
  v: string;
  k: string;
}

// stack items top first: about to be added (faded), about to be used (white stroke), the rest
interface StackView {
  pending: StackItem[];
  read: StackItem[];
  rest: StackItem[];
}

// steps that aren't an opcode, drawn as clickable chips: the P2SH / witness handover and the end
interface Chip {
  x: number;
  y: number;
  width: number;
  label: string;
  kind: 'handover' | 'valid' | 'invalid';
  step: number;
}

// how a stack item arrives on the step after the op that added it; `from` is the slot it slides from (+ = below)
interface ItemAnim {
  cls: 'enter-push' | 'enter-move' | 'enter-replace' | 'enter-alt-left' | 'enter-alt-right';
  from?: number;
}

interface Tooltip {
  title: string;
  label?: string;
  text?: string;
  hex?: string;
  notExecuted?: boolean;
  error?: string;
  valid?: boolean;
  note?: string;
}

// smooth scrolling, unless the user asked for reduced motion (the CSS media query doesn't reach JS scrolls)
function scrollBehavior(animate = true): ScrollBehavior {
  return animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto';
}

const PAD = 16;
const BOX_PAD = 16; // leaves room for the ▶ marker left of the blocks
const STACK_DRAWN = 25; // stack items drawn from the top (the pane shows ~10); "+N more" draws the rest on demand
const RENDER_MARGIN = 2000; // px drawn above and below the visible part of the script pane: generous, so fast scrolling doesn't outrun it
const MAX_INDENT_LEVELS = 20;
const BOX_GAP = 18;
// sizes: desktop, mobile; charW is a fallback estimate of the bold label font's character width when text can't be measured (SSR)
// codeRowPx is what a code row spends outside its text in pixels: the line number's padding and the row's own
// codeRowChars is the same in characters, besides the line number: the fold column, the indent of a value's rows and a right margin
// paneH is the script pane's maximum height until it's expanded: on desktop a whole P2PKH or P2WPKH fits without scrolling
const SIZES = {
  desktop: { font: 16, charW: 10.5, rowH: 30, segH: 22, hexFont: 16, lineH: 24, codeFont: 14, codeRowPx: 32, codeRowChars: 6, dataEndsMax: 16, paneH: 396 },
  mobile: { font: 14, charW: 9.2, rowH: 32, segH: 24, hexFont: 14, lineH: 28, codeFont: 11, codeRowPx: 20, codeRowChars: 5, dataEndsMax: 7, paneH: 216 }, // taller lines, easier to tap
};
const PANE_EXPANSION = 1.5;
const PANE_EXPANDABLE_FROM = 1.5; // a script only slightly taller than the pane just scrolls
const CODE_BOTTOM = 12;
const CODE_MIN_CHARS = 16;
const DATA_ROW_CHARS = 16; // what a row with a shortened value spends besides the value's two ends: a push opcode's name and the … button
const CARD_GAP = 4;
const NOT_COPIED = '.line-number, .fold-column, .section-name, .comment, .hint-slot, .step-line, .expand[aria-expanded="true"]';
const HEX_MIN_BYTES = 4;
const HEX_EMPTY_PAD = 16;
const HEX_MARKER_INSET = 12;
const HEX_TOOLTIP_GAP = 12;
const MONO_CHAR_RATIO = 0.6;
const LABEL_CHAR_W = 7; // estimate for the 12px section labels
const CHIP_H = 24;
const CHIP_FONT = 12;
const FOLD_MIN = 6; // fold runs of this many not-executed ops (inscription envelopes)
const TOOLTIP_HEX_MAX = 600;
const TOOLTIP_HEX_ENDS = 32;
const TOOLTIP_MARGIN = 12;
const TOOLTIP_EDGE = 8;
const VIEW_STORAGE_KEY = 'script-debugger-view';
// icon next to a stack item whose value was recognised
const LABEL_ICONS = new Map([
  [pushLabels.signature, 'signature'],
  [pushLabels.publicKey, 'key'],
  [pushLabels.publicKeyHash, 'hashtag'],
  [pushLabels.scriptHash, 'hashtag'],
  [pushLabels.hash, 'hashtag'],
  [pushLabels.redeemScript, 'code'],
]);
const COPY_OPS = new Set(['OP_DUP', 'OP_2DUP', 'OP_3DUP', 'OP_OVER', 'OP_2OVER', 'OP_PICK', 'OP_TUCK', 'OP_IFDUP']);
const MOVE_OPS = new Set(['OP_SWAP', 'OP_ROT', 'OP_2SWAP', 'OP_2ROT', 'OP_ROLL']);

@Component({
  selector: 'app-script-debugger',
  templateUrl: './script-debugger.component.html',
  styleUrls: ['./script-debugger.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ScriptDebuggerComponent implements OnChanges, AfterViewInit, AfterViewChecked, OnDestroy {
  @Input() tx: Transaction;
  @Input() vinIndex: number;
  @Input() isMobile = false;
  @Output() hide = new EventEmitter<void>();

  @ViewChild('scriptPane') scriptPane: ElementRef<HTMLDivElement>;
  @ViewChild('stackScroll') stackScroll: ElementRef<HTMLDivElement>;
  @ViewChild('tooltipEl') tooltipEl: ElementRef<HTMLDivElement>;
  @ViewChild('cardEl') cardEl: ElementRef<HTMLDivElement>;
  @HostBinding('attr.tabindex') tabindex = 0; // focusable, for the arrow keys
  @HostBinding('attr.role') role = 'group';
  private ariaLabels = {
    stepping: $localize`:@@script-debugger.aria-label:Script debugger. Use the left and right arrow keys to step through the script`,
    idle: $localize`:@@script-debugger.aria-label-idle:Script debugger`,
  };
  @HostBinding('attr.aria-label') get ariaLabel(): string {
    return this.program ? this.ariaLabels.stepping : this.ariaLabels.idle;
  }
  @HostBinding('class.animate') animate = false; // only a single step forward animates; jumps and going back snap

  blockFont = SIZES.desktop.font;
  rowH = SIZES.desktop.rowH;
  segH = SIZES.desktop.segH;
  hexFont = SIZES.desktop.hexFont;
  lineH = SIZES.desktop.lineH;
  codeFont = SIZES.desktop.codeFont;
  private paneH = SIZES.desktop.paneH;
  readonly hexGap = HEX_GAP;
  paneExpanded = false;
  view: 'code' | 'hex' = 'code';
  tooltipHidden = false;
  lines: CodeLine[] = [];
  visibleLines: CodeLine[] = [];
  windowTop = 0;
  pinnedSection: CodeLine | null = null; // header of the section at the top of the pane, once it has scrolled out of view
  gutterChars = 1;
  card: Card | null = null;
  private lineByOp = new Map<number, number>();
  private lineByStep = new Map<number, number>();
  private charsPerRow = CODE_MIN_CHARS;
  private lineChars = Infinity;
  private foldRuns = new Map<number, number>(); // first op of each run of FOLD_MIN or more not-executed ops → its length
  private foldStarts = new Map<number, number>(); // every other op of such a run → the run's first op
  private notExecutedLabel = $localize`:@@script-debugger.not-executed:not executed`;
  private expandedFolds = new Set<number>();
  private expandedData = new Set<number>();
  private collapsedSections = new Set<ScriptSection>();
  private charW = SIZES.desktop.charW;
  private cellW = 0;
  private bytesPerRow = 16;
  private measuredPane: HTMLElement | null = null;
  private allSteps: Step[] = [];
  readonly labelCharW = LABEL_CHAR_W;

  program: ScriptProgram | null = null;
  tooLarge = false; // over the memory budget, so not run
  steps: Step[] = []; // only the steps that can be navigated to (folded runs keep their first step)
  blocks: Block[] = [];
  boxes: Box[] = [];
  chips: Chip[] = [];
  // only what's near the visible part of the script pane is drawn, so huge scripts (BitVM, thousands of ops) stay fast
  visibleBlocks: Block[] = [];
  visibleBoxes: Box[] = [];
  private windowFrame = 0;
  private lastStepAt = 0;
  private destroyed = false; // a pending timeout or frame must not update a closed debugger
  private rapid = false; // the last step came right after the one before (a held arrow key)
  readonly chipH = CHIP_H;
  blockByOp = new Map<number, Block>();
  svgWidth = 0;
  svgHeight = 0;
  private paneWidth = 0;
  private resizeObserver: ResizeObserver | undefined;
  index = 0;

  mainView: StackView = { pending: [], read: [], rest: [] };
  altView: StackView = { pending: [], read: [], rest: [] };
  showAlt = false;
  valid = false;
  hiddenBelow = 0;
  notDrawn = 0; // stack items below the drawn top (see STACK_DRAWN), counted in "+N more"
  atDrawnEnd = false; // scrolled to the last drawn item while more aren't drawn: the legend offers "Show all"
  private drawWholeStack = false; // "+N more" was clicked: draw every stack item
  expanded: string | null = null; // item tapped to show its full value
  mainAnims: ItemAnim[] = []; // by top-first position in read + rest
  altAnims: ItemAnim[] = [];
  mainGhosts: string[] = []; // items the last op removed, fading out
  leaving = false; // the next op removes the items it reads without adding anything (DROP, VERIFY, …)
  private notExecutedOps = new Set<number>();
  labelByValue = new Map<string, string>(); // recognised pushes, so copies and computed values (DUP, HASH160) get them too
  readonly labelIcons = LABEL_ICONS;

  handoverLabels = {
    p2sh: $localize`:@@script-debugger.handover:P2SH handover`,
    witness: $localize`:@@script-debugger.witness-handover:Witness handover`,
  };
  endLabels = {
    valid: $localize`:@@script-debugger.valid:Valid ✓`,
    invalid: $localize`:@@script-debugger.invalid:Invalid`,
  };

  sectionLabels: Record<ScriptSection, string> = {
    scriptsig: $localize`:@@script-debugger.section.scriptsig:ScriptSig`,
    scriptpubkey: $localize`:@@script-debugger.section.scriptpubkey:ScriptPubKey`,
    witness: $localize`:@@script-debugger.section.witness:Witness`,
    redeemscript: $localize`:@@script-debugger.section.redeemscript:Redeem script`,
    witnessscript: $localize`:@@script-debugger.section.witnessscript:Witness script`,
    tapscript: $localize`:@@script-debugger.section.tapscript:Tapscript`,
    template: $localize`:@@script-debugger.section.implicit-script:Implicit script`,
  };

  private measureCtx: CanvasRenderingContext2D | null | undefined;

  // keys and scrolling are listened to outside Angular: a held arrow key or a smooth scroll fires ~120 events a second,
  // and each would otherwise run change detection for the whole app. Only this component is updated, and only when needed
  constructor(private cd: ChangeDetectorRef, private host: ElementRef<HTMLElement>, zone: NgZone, private storageService: StorageService) {
    if (this.storageService.getValue(VIEW_STORAGE_KEY) === 'hex') {
      this.view = 'hex';
    }
    zone.runOutsideAngular(() => {
      host.nativeElement.addEventListener('keydown', this.onKeydown);
      host.nativeElement.addEventListener('scroll', this.onScroll, { capture: true, passive: true }); // scroll doesn't bubble
      if (typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(this.onResize);
        this.resizeObserver.observe(host.nativeElement);
      }
    });
  }

  ngAfterViewInit(): void {
    const host = this.host.nativeElement;
    const box = host.getBoundingClientRect();
    if (box.bottom <= 0 || box.top >= window.innerHeight) {
      host.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest' });
    }
    host.focus({ preventScroll: true });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.host.nativeElement.removeEventListener('keydown', this.onKeydown);
    this.host.nativeElement.removeEventListener('scroll', this.onScroll, { capture: true });
    this.resizeObserver?.disconnect();
    cancelAnimationFrame(this.windowFrame);
  }

  private onKeydown = (event: KeyboardEvent): void => {
    const hasModifier = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
    if (hasModifier || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) {
      return;
    }
    event.preventDefault();
    // a focused stack item is redrawn by the step, which would drop focus and stop the arrow keys
    this.host.nativeElement.focus({ preventScroll: true });
    if (event.key === 'ArrowRight') {
      this.next();
    } else {
      this.prev();
    }
    this.cd.detectChanges();
  };

  private onResize = (): void => {
    const pane = this.scriptPane?.nativeElement;
    if (!pane || this.destroyed || pane.clientWidth === this.paneWidth) {
      return;
    }
    if (this.view === 'code') {
      this.paneWidth = pane.clientWidth;
      if (this.measureCode()) {
        this.rebuild();
      }
      this.updateWindow();
      this.cd.detectChanges();
      return;
    }
    const anchor = this.anchor;
    if (!anchor) {
      return;
    }
    this.paneWidth = pane.clientWidth;
    this.rewrapHex();
    this.cd.detectChanges();
    this.positionTooltip();
  };

  private onScroll = (event: Event): void => {
    if (event.target === this.stackScroll?.nativeElement) {
      this.updateScrollState();
    } else if (event.target === this.scriptPane?.nativeElement && !this.windowFrame) {
      this.windowFrame = requestAnimationFrame(() => {
        this.windowFrame = 0;
        const hadCard = !!this.card;
        this.card = null;
        if (this.updateWindow() || hadCard) {
          this.cd.detectChanges();
        }
      });
    }
  };

  // width of a block name in the bold block font, measured so wide letters (PUSHNUM, M, W) get their padding
  private textWidth(text: string, fontSize = this.blockFont, mono = false): number {
    if (this.measureCtx === undefined) {
      this.measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    }
    if (!this.measureCtx) {
      return mono ? text.length * fontSize * MONO_CHAR_RATIO : text.length * this.charW * fontSize / this.blockFont;
    }
    this.measureCtx.font = mono ? `${fontSize}px monospace` : `700 ${fontSize}px ${getComputedStyle(document.body).fontFamily}`;
    return this.measureCtx.measureText(text).width;
  }

  ngOnChanges(changes: SimpleChanges): void {
    const size = this.isMobile ? SIZES.mobile : SIZES.desktop;
    ({ font: this.blockFont, charW: this.charW, rowH: this.rowH, segH: this.segH, hexFont: this.hexFont, lineH: this.lineH, codeFont: this.codeFont, paneH: this.paneH } = size);
    if (!changes.tx && !changes.vinIndex) {
      // only isMobile changed: lay out again at the new size, staying on the same step
      if (this.program) {
        this.measure();
        this.rebuild();
        setTimeout(() => this.scrollToCurrent());
      }
      return;
    }
    if (changes.vinIndex && !changes.vinIndex.firstChange) {
      this.host.nativeElement.focus({ preventScroll: true });
    }
    const vin = this.tx?.vin?.[this.vinIndex];
    const program = vin ? buildProgram(vin) : null;
    // too large to run in the browser (past the parse ceiling, or the run passes its memory budget): show a message instead
    let allSteps: Step[] | null = null;
    this.tooLarge = !!program && !withinBudget(program);
    if (program && !this.tooLarge) {
      try {
        allSteps = new ScriptVM().run(program, new TxSigChecker(this.tx, this.vinIndex));
      } catch (e) {
        if (!(e instanceof BudgetExceeded)) {
          throw e;
        }
        this.tooLarge = true;
      }
    }
    this.program = allSteps ? program : null;
    if (!this.program) {
      this.steps = [];
      this.blocks = [];
      this.boxes = [];
      this.lines = [];
      this.updateWindow();
      return;
    }
    this.allSteps = allSteps;
    this.labelByValue = new Map(this.program.ops.filter(op => op.data && op.label).map(op => [op.data, op.label]));
    // anything a hash opcode computed, unless a push already gave it a more specific label
    for (const step of allSteps) {
      const op = step.opIndex !== null ? this.program.ops[step.opIndex] : null;
      if (HASH_OPS.includes(op?.code) && !step.notExecuted && step.pushes[0] && !this.labelByValue.has(step.pushes[0])) {
        this.labelByValue.set(step.pushes[0], pushLabels.hash);
      }
    }
    this.notExecutedOps = new Set(allSteps.filter(step => step.notExecuted).map(step => step.opIndex));
    this.findFoldRuns();
    this.expandedFolds.clear();
    this.expandedData.clear();
    this.collapsedSections.clear();
    this.steps = [];
    this.measure();
    this.rebuild();
    this.index = 0;
    this.tooltipHidden = false;
    this.drawWholeStack = false;
    this.updateStack(null);
    setTimeout(() => this.scrollToCurrent());
  }

  get step(): Step | undefined {
    return this.steps[this.index];
  }

  get currentCategory(): OpCategory | null {
    const opIndex = this.step?.opIndex;
    if (typeof opIndex !== 'number') {
      return null;
    }
    const code = this.program.ops[opIndex].code;
    return code === null ? 'push' : OPCODES[code].category;
  }

  get currentLine(): number {
    const opIndex = this.step?.opIndex;
    return (typeof opIndex === 'number' ? this.lineByOp.get(opIndex) : this.lineByStep.get(this.index)) ?? -1;
  }

  // what the current code line says after its code: what is specific to this step, else what the opcode does
  get hint(): string | null {
    const tooltip = this.isMobile ? null : this.tooltip;
    if (!tooltip) {
      return null;
    }
    return tooltip.error || tooltip.note || (tooltip.notExecuted ? this.notExecutedLabel : tooltip.text || tooltip.title);
  }

  get currentBlock(): Block | undefined {
    const opIndex = this.step?.opIndex;
    return typeof opIndex === 'number' ? this.blockByOp.get(opIndex) : undefined;
  }

  get currentChip(): Chip | undefined {
    return this.chips.find(chip => chip.step === this.index);
  }

  // what the hex view's tooltip points at: the current block or chip
  get anchor(): { x: number, y: number, h: number } | undefined {
    const target = this.currentBlock ?? this.currentChip ?? this.blocks[0];
    return target && { x: PAD + BOX_PAD, y: target.y, h: target === this.currentChip ? CHIP_H : this.segH };
  }

  get hexMarker(): { x: number, y: number } | undefined {
    const segment = this.currentBlock?.segments?.[0];
    if (segment) {
      return { x: segment.x + (segment.textW ? (this.cellW - HEX_GAP) / 2 : HEX_MARKER_INSET), y: segment.y };
    }
    const chip = this.currentChip;
    return chip && { x: chip.x + HEX_MARKER_INSET, y: chip.y };
  }

  // The data of the current op as its tooltip shows it. The bytes are already on screen, so only data shortened
  // there is shown, as its first and last TOOLTIP_HEX_ENDS characters
  get tooltipHex(): string | undefined {
    const hex = this.tooltip?.hex;
    const line = this.lines[this.currentLine];
    const shortened = this.view === 'hex'
      ? this.currentBlock?.segments.some(segment => segment.kind === 'elided')
      : line?.expandable && !line.expanded;
    if (!hex || !shortened) {
      return undefined;
    }
    return hex.length > 2 * TOOLTIP_HEX_ENDS ? `${hex.slice(0, TOOLTIP_HEX_ENDS)}…${hex.slice(-TOOLTIP_HEX_ENDS)}` : hex;
  }

  get codeHeight(): number {
    return this.lines.length * this.lineH + CODE_BOTTOM;
  }

  get paneMaxHeight(): number {
    return this.paneExpanded && this.paneExpandable ? this.paneH * PANE_EXPANSION : this.paneH;
  }

  get paneExpandable(): boolean {
    return (this.view === 'hex' ? this.svgHeight : this.codeHeight) >= this.paneH * PANE_EXPANDABLE_FROM;
  }

  togglePane(): void {
    this.paneExpanded = !this.paneExpanded;
    setTimeout(() => {
      if (this.paneExpanded) {
        this.updateScrollState();
      } else {
        this.scrollToCurrent();
      }
    });
  }

  toggleView(): void {
    this.view = this.view === 'hex' ? 'code' : 'hex';
    this.storageService.setValue(VIEW_STORAGE_KEY, this.view);
    this.animate = false;
    this.card = null;
    this.measure();
    this.rebuild();
    setTimeout(() => this.scrollToCurrent());
  }

  // Lays the script out again for the current view and folds. The current step stays current, or the fold that now hides it
  private rebuild(): void {
    const current = this.step;
    this.steps = this.allSteps.filter(step => step.opIndex === null || !this.isHidden(step.opIndex));
    this.layout(this.allSteps);
    this.assignChipSteps();
    if (current) {
      const shown = current.opIndex !== null && this.isHidden(current.opIndex) ? this.foldStarts.get(current.opIndex) : current.opIndex;
      const index = current.opIndex === null ? this.steps.indexOf(current) : this.steps.findIndex(step => step.opIndex === shown);
      this.index = Math.max(0, index);
    }
  }

  private findFoldRuns(): void {
    const ops = this.program.ops;
    this.foldRuns.clear();
    this.foldStarts.clear();
    let i = 0;
    while (i < ops.length) {
      let run = 1;
      while (this.notExecutedOps.has(i) && this.notExecutedOps.has(i + run) && ops[i + run].section === ops[i].section) {
        run++;
      }
      if (run >= FOLD_MIN) {
        this.foldRuns.set(i, run);
        for (let k = 1; k < run; k++) {
          this.foldStarts.set(i + k, i);
        }
      }
      i += run;
    }
  }

  private isHidden(opIndex: number): boolean {
    const start = this.foldStarts.get(opIndex);
    return start !== undefined && !this.expandedFolds.has(start);
  }

  toggleFold(opIndex: number): void {
    if (!this.expandedFolds.delete(opIndex)) {
      this.expandedFolds.add(opIndex);
    }
    this.animate = false;
    this.rebuild();
    this.updateStack(null);
  }

  toggleData(opIndex: number): void {
    if (!this.expandedData.delete(opIndex)) {
      this.expandedData.add(opIndex);
    }
    this.card = null;
    this.rebuild();
  }

  toggleSection(section: ScriptSection): void {
    if (!this.collapsedSections.delete(section)) {
      this.collapsedSections.add(section);
    }
    this.card = null;
    const pane = this.scriptPane?.nativeElement;
    const headerTop = this.lines.findIndex(line => line.section === section) * this.lineH;
    if (pane && pane.scrollTop > headerTop) {
      // toggled from the pinned header, which goes away once the real one is back in view
      pane.scrollTop = headerTop;
      this.host.nativeElement.focus({ preventScroll: true });
    }
    this.rebuild();
  }

  // Copies a selection spanning several code lines (event) as one "NAME data" line per op: the rows of an
  // expanded value are joined back into the value instead of being copied as separate lines
  onCopy(event: ClipboardEvent): void {
    const selection = window.getSelection();
    if (!selection?.rangeCount || !event.clipboardData) {
      return;
    }
    const lines = Array.from(selection.getRangeAt(0).cloneContents().querySelectorAll('.line'));
    if (lines.length < 2) {
      return;
    }
    let text = '';
    let previous: 'data' | 'expanded' | 'other' = 'other';
    for (const line of lines) {
      const isData = line.classList.contains('line-data');
      const kind = isData ? 'data' : line.querySelector('.expand[aria-expanded="true"]') ? 'expanded' : 'other';
      for (const skipped of Array.from(line.querySelectorAll(NOT_COPIED))) {
        skipped.remove();
      }
      const content = line.textContent.replace(/\s+/g, ' ').trim();
      if (content) {
        const joins = isData && previous !== 'other' && text !== '';
        text += (joins ? (previous === 'data' || text.endsWith('\n') ? '' : ' ') : text && !text.endsWith('\n') ? '\n' : '') + content;
      } else if (text && !text.endsWith('\n')) {
        text += '\n';
      }
      previous = kind;
    }
    event.clipboardData.setData('text/plain', text.trimEnd());
    event.preventDefault();
  }

  private measure(): boolean {
    return this.view === 'hex' ? this.measureHex() : this.measureCode();
  }

  // In code view, how many characters of an op's line and of an expanded value's row fit in the script pane. Returns true when that changed
  private measureCode(): boolean {
    const pane = this.scriptPane?.nativeElement;
    this.gutterChars = String(this.program?.ops.length ?? 0).length;
    if (!pane) {
      return false;
    }
    const charW = this.codeCharWidth();
    const { codeRowPx, codeRowChars } = this.isMobile ? SIZES.mobile : SIZES.desktop;
    const chars = Math.floor((pane.clientWidth - codeRowPx) / charW) - this.gutterChars - codeRowChars;
    const charsPerRow = Math.max(CODE_MIN_CHARS, chars - chars % 2);
    const lineChars = chars + INDENT_CHARS;
    const changed = charsPerRow !== this.charsPerRow || lineChars !== this.lineChars;
    this.charsPerRow = charsPerRow;
    this.lineChars = lineChars;
    return changed;
  }

  private toggleTooltip(): void {
    if (!this.isMobile) {
      this.tooltipHidden = !this.tooltipHidden;
    }
  }

  private rewrapHex(): void {
    if (this.measureHex()) {
      this.rebuild();
      this.cd.detectChanges();
    }
  }

  // In hex view, measures the hex font and how many bytes fit in a row of the script pane (the last known count
  // while the pane isn't rendered yet). Returns true when the row size changed, so the layout has to run again
  private measureHex(): boolean {
    if (this.view !== 'hex') {
      return false;
    }
    const hexCharW = this.textWidth('0', this.hexFont, true) || this.hexFont * MONO_CHAR_RATIO;
    const minCellW = HEX_CHARS_PER_BYTE * hexCharW;
    const pane = this.scriptPane?.nativeElement;
    if (!pane) {
      this.cellW = minCellW;
      return false;
    }
    const room = pane.clientWidth - 2 * (PAD + BOX_PAD);
    const bytesPerRow = Math.max(HEX_MIN_BYTES, Math.floor(room / minCellW));
    const cellW = Math.max(minCellW, room / bytesPerRow);
    const changed = bytesPerRow !== this.bytesPerRow || cellW !== this.cellW;
    this.bytesPerRow = bytesPerRow;
    this.cellW = cellW;
    return changed;
  }

  next(): void {
    this.goTo(this.index + 1);
  }

  prev(): void {
    this.goTo(this.index - 1);
  }

  restart(): void {
    this.goTo(0);
  }

  goTo(index: number): void {
    if (index < 0 || index >= this.steps.length || index === this.index) {
      return;
    }
    const executed = index === this.index + 1 ? this.step : null;
    this.index = index;
    // steps coming faster than a smooth scroll lasts (a held key): jump instead of starting another scroll every step
    const now = performance.now();
    this.rapid = now - this.lastStepAt < 200;
    this.lastStepAt = now;
    this.updateStack(executed);
    this.cd.markForCheck();
    setTimeout(() => this.scrollToCurrent());
  }

  goToChip(chip: Chip): void {
    if (chip.step === this.index) {
      this.toggleTooltip();
      return;
    }
    this.goTo(chip.step);
  }

  goToBlock(block: Block): void {
    if (block === this.currentBlock) {
      this.toggleTooltip();
      return;
    }
    this.goToOp(block.ops[0]);
  }

  goToOp(opIndex: number): void {
    this.goTo(this.stepOfOp(opIndex));
  }

  private stepOfOp(opIndex: number): number {
    const i = this.steps.findIndex(step => step.opIndex === opIndex);
    // with OP_SUCCESS no tapscript op runs, so any of them jumps to the one that makes the script succeed
    return i === -1 && this.steps[this.steps.length - 1]?.opSuccess ? this.steps.length - 1 : i;
  }

  // Opens the hover card of a code line under the hovered element (event.currentTarget)
  showCard(line: CodeLine, event: MouseEvent): void {
    const pane = this.scriptPane?.nativeElement;
    const index = line.kind === 'op' ? this.steps.findIndex(step => step.opIndex === line.opIndex) : line.step ?? -1;
    if (!pane || this.isMobile) {
      return;
    }
    const tooltip = index === -1 ? this.opTooltip(this.program.ops[line.opIndex]) : this.stepTooltip(index);
    const target = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const box = pane.getBoundingClientRect();
    this.card = {
      tooltip,
      hex: line.expandable && !line.expanded && tooltip.hex ? this.cutHex(tooltip.hex) : undefined,
      left: target.left - box.left + pane.scrollLeft,
      top: target.top - box.top + pane.scrollTop,
      bottom: target.bottom - box.top + pane.scrollTop,
    };
  }

  hideCard(): void {
    this.card = null;
  }

  private cutHex(hex: string): string {
    return hex.length > TOOLTIP_HEX_MAX ? hex.slice(0, TOOLTIP_HEX_MAX) + '…' : hex;
  }

  get tooltip(): Tooltip | null {
    return this.step ? this.stepTooltip(this.index) : null;
  }

  private stepTooltip(index: number): Tooltip {
    const step = this.steps[index];
    if (step.opIndex === null) {
      if (step.result) {
        return step.result === 'valid'
          ? { title: this.endLabels.valid, valid: true,
            text: $localize`:@@script-debugger.valid-text:The script ended with a true item on the stack, so the input can be spent` }
          : { title: this.endLabels.invalid, error: step.error };
      }
      const toRedeem = this.program.emptyRedeem || this.program.ops[this.nextOpIndex(index)]?.section === 'redeemscript';
      return toRedeem
        ? { title: this.handoverLabels.p2sh,
          text: $localize`:@@script-debugger.handover-text:The redeem script matches the hash. The stack goes back to how ScriptSig left it, without the redeem script, and the redeem script runs on it` }
        : { title: this.handoverLabels.witness,
          text: $localize`:@@script-debugger.witness-handover-text:The witness program matches. The stack is cleared and the witness items take over` };
    }
    const folded = this.expandedFolds.has(step.opIndex) ? undefined : this.foldRuns.get(step.opIndex);
    if (folded) {
      return { title: $localize`:@@script-debugger.folded:${folded}:count: opcodes`, notExecuted: true,
        text: $localize`:@@script-debugger.folded-text:Inside a false IF branch, so the interpreter reads each opcode but doesn't execute it` };
    }
    const tooltip = this.opTooltip(this.program.ops[step.opIndex]);
    if (step.sigAssumed) {
      tooltip.note = $localize`:@@script-debugger.sig-not-verified:Not verified: any non-empty signature passes.`;
    }
    tooltip.notExecuted = step.notExecuted;
    tooltip.error = step.error;
    if (step.opSuccess) {
      tooltip.valid = true;
      tooltip.text = $localize`:@@script-debugger.op-success:OP_SUCCESS: in tapscript this opcode makes the whole script succeed`;
    }
    return tooltip;
  }

  private opTooltip(op: ScriptOp): Tooltip {
    let tooltip: Tooltip;
    if (op.code === null && !op.data) {
      tooltip = { title: $localize`:@@script-debugger.empty-item:Empty item`,
        text: $localize`:@@script-debugger.empty-item-text:Pushes an empty item (zero, false) onto the stack. Often the dummy item CHECKMULTISIG consumes, a false condition for IF / NOTIF, or an empty signature that makes CHECKSIG return false` };
    } else if (op.code === null) {
      tooltip = { title: $localize`:@@script-debugger.witness-item:Witness item`, label: op.label, hex: op.data };
    } else {
      tooltip = { title: OPCODES[op.code].name, label: op.label, text: OPCODES[op.code].description, hex: op.data || undefined };
    }
    return tooltip;
  }

  // executed: the step just run when moving one step forward, to animate what it did
  private updateStack(executed: Step | null): void {
    const step = this.step;
    this.expanded = null;
    this.animate = !!executed;
    this.mainAnims = [];
    this.altAnims = [];
    this.mainGhosts = [];
    this.card = null;
    if (!step) {
      return;
    }
    if (executed && !executed.notExecuted) {
      this.planAnimations(executed, step);
    }
    this.notDrawn = 0;
    // SWAP / ROT / ROLL… only reorder the items they read: nothing new is added, so nothing to show as pending
    const op = step.opIndex !== null ? this.program.ops[step.opIndex] : null;
    const reorders = typeof op?.code === 'number' && MOVE_OPS.has(OPCODES[op.code].name);
    this.mainView = this.stackView(step.stack, Math.min(step.reads, step.stack.length), reorders ? [] : step.pushes);
    this.altView = this.stackView(step.alt, step.altReads, step.altPushes);
    this.showAlt = step.alt.length > 0 || step.altPushes.length > 0;
    const next = this.steps[this.index + 1];
    this.leaving = !!next && !step.pushes.length && next.stack.length < step.stack.length;
    this.valid = step.result === 'valid' && !step.opSuccess;
  }

  private stackView(stack: string[], reads: number, pushes: string[]): StackView {
    const items = stack.map((v, pos) => ({ v, k: `${pos}:${v}` })).reverse();
    // only the top of a deep stack is drawn, so each step repaints a short column, not hundreds of items
    const drawn = this.drawWholeStack ? items.length : Math.min(items.length, Math.max(reads, STACK_DRAWN));
    this.notDrawn += items.length - drawn;
    return {
      pending: [...pushes].reverse().map((v, i) => ({ v, k: `p${this.index}:${i}` })), // new each step, so the pulse restarts
      read: items.slice(0, reads),
      rest: items.slice(reads, drawn),
    };
  }

  private planAnimations(executed: Step, step: Step): void {
    const op = executed.opIndex !== null ? this.program.ops[executed.opIndex] : null;
    const name = typeof op?.code === 'number' ? OPCODES[op.code].name : null;
    const before = [...executed.stack].reverse();
    const after = [...step.stack].reverse();
    const added = executed.pushes.length;
    const removed = before.length - (after.length - added);

    if (name === 'OP_TOALTSTACK') {
      this.altAnims[0] = { cls: 'enter-alt-left' };
    } else if (name === 'OP_FROMALTSTACK') {
      this.mainAnims[0] = { cls: 'enter-alt-right' };
    } else if (name && (COPY_OPS.has(name) || MOVE_OPS.has(name))) {
      // slide each item from where it was: positions count from the bottom, since the stack sits at the bottom
      const used = new Set<number>();
      for (let j = 0; j < added; j++) {
        let i = before.findIndex((item, k) => item === after[j] && !used.has(k));
        if (i === -1) {
          i = before.indexOf(after[j]);
        }
        used.add(i);
        this.mainAnims[j] = i === -1 ? { cls: 'enter-push' } : { cls: 'enter-move', from: after.length - before.length - j + i };
      }
    } else {
      const push = op && (op.code === null || OPCODES[op.code].category === 'push');
      for (let j = 0; j < added; j++) {
        this.mainAnims[j] = { cls: push ? 'enter-push' : 'enter-replace' };
      }
      this.mainGhosts = before.slice(0, Math.max(0, removed));
    }

  }

  // how many stack items are scrolled out of view below or not drawn at all, for "+N more" (the edge fades are pure CSS)
  updateScrollState(): void {
    const stack = this.stackScroll?.nativeElement;
    if (!stack || this.destroyed) {
      return;
    }
    const bottom = stack.scrollTop + stack.clientHeight;
    const scrolledOut = Array.from(stack.querySelectorAll<HTMLElement>('.stack-item'))
      .filter(item => item.offsetTop + item.offsetHeight / 2 > bottom).length;
    const hiddenBelow = this.notDrawn + scrolledOut;
    const atDrawnEnd = this.notDrawn > 0 && scrolledOut === 0;
    if (hiddenBelow !== this.hiddenBelow || atDrawnEnd !== this.atDrawnEnd) {
      this.hiddenBelow = hiddenBelow;
      this.atDrawnEnd = atDrawnEnd;
      this.cd.detectChanges(); // only ever called outside a change detection pass (a timeout or a scroll), maybe outside Angular
    }
  }

  // "+N more" clicked: draw the rest of the stack too (until another input is opened)
  drawAllStack(): void {
    if (!this.notDrawn) {
      return;
    }
    this.drawWholeStack = true;
    this.updateStack(null);
    this.cd.markForCheck();
    setTimeout(() => this.updateScrollState());
  }

  toggleExpanded(key: string): void {
    this.expanded = this.expanded === key ? null : key;
  }

  private nextOpIndex(index: number): number {
    for (let i = index + 1; i < this.steps.length; i++) {
      if (this.steps[i].opIndex !== null) {
        return this.steps[i].opIndex;
      }
    }
    return -1;
  }

  // match the chips and the handover and result lines to their steps: handovers in order, then the final step
  private assignChipSteps(): void {
    const handovers = this.steps.map((step, i) => step.opIndex === null && !step.result ? i : -1).filter(i => i >= 0);
    let h = 0;
    for (const chip of this.chips) {
      chip.step = chip.kind === 'handover' ? handovers[h++] : this.steps.length - 1;
    }
    h = 0;
    this.lineByStep.clear();
    this.lines.forEach((line, n) => {
      if (line.kind === 'handover' || line.kind === 'result') {
        line.step = line.kind === 'handover' ? handovers[h++] : this.steps.length - 1;
        this.lineByStep.set(line.step, n);
      }
    });
  }

  private layout(steps: Step[]): void {
    this.blocks = [];
    this.boxes = [];
    this.chips = [];
    this.lines = [];
    this.blockByOp.clear();
    this.lineByOp.clear();
    if (this.view === 'hex') {
      this.layoutHex(steps);
    } else {
      this.layoutCode(steps);
    }
    this.updateWindow();
  }

  private layoutCode(steps: Step[]): void {
    const ops = this.program.ops;
    const lines = this.lines;
    const { dataEndsMax } = this.isMobile ? SIZES.mobile : SIZES.desktop;
    let handovers = steps.filter(step => step.opIndex === null && !step.result).length;
    let i = 0;
    while (i < ops.length) {
      const section = ops[i].section;
      if (handovers && isHandover(ops[i - 1]?.section, section)) {
        lines.push({ kind: 'handover', text: section === 'redeemscript' ? this.handoverLabels.p2sh : this.handoverLabels.witness, indent: 0 });
        handovers--;
      }
      const collapsed = this.collapsedSections.has(section);
      const header = lines.length;
      lines.push({ kind: 'section', text: this.sectionLabels[section], indent: 0, section, expanded: !collapsed, brace: collapsed ? '{ … }' : '{' });
      const laid = layoutCodeSection(ops, i, {
        groupAt: at => this.blockOps(at),
        isFoldStart: at => this.foldRuns.has(at) && this.expandedFolds.has(at),
        notExecuted: this.notExecutedOps,
        expandedData: this.expandedData,
        charsPerRow: this.charsPerRow,
        lineChars: this.lineChars,
        dataEnds: Math.min(Math.floor((this.charsPerRow - DATA_ROW_CHARS) / 2), dataEndsMax),
        maxIndent: MAX_INDENT_LEVELS,
        emptyLabel: HEX_EMPTY_LABEL,
        foldLabel: count => $localize`:@@script-debugger.folded-line:${count}:count: ops not executed`,
        innerLabel: op => op.inner && this.sectionLabels[op.inner],
      });
      for (const line of laid.lines) {
        if (line.kind !== 'data') {
          this.lineByOp.set(line.opIndex, collapsed ? header : lines.length);
        }
        if (!collapsed) {
          lines.push(line);
        }
      }
      if (!collapsed) {
        lines.push({ kind: 'section', text: '', indent: 0, brace: '}' });
      }
      i = laid.next;
    }
    // an empty redeem script has no ops, but its handover still happens
    if (this.program.emptyRedeem && handovers) {
      lines.push({ kind: 'handover', text: this.handoverLabels.p2sh, indent: 0 });
      lines.push({ kind: 'section', text: $localize`:@@script-debugger.section.redeemscript-empty:Redeem script (empty)`, indent: 0, brace: '{ }' });
    }
    const last = steps[steps.length - 1];
    if (last?.result) {
      const valid = last.result === 'valid';
      lines.push({ kind: 'result', text: valid ? this.endLabels.valid : this.endLabels.invalid, indent: 0, valid });
    }
  }

  private layoutHex(steps: Step[]): void {
    const ops = this.program.ops;
    let handovers = steps.filter(step => step.opIndex === null && !step.result).length;

    let y = PAD;
    let maxRight = 0;
    let i = 0;
    while (i < ops.length) {
      const section = ops[i].section;
      if (handovers && isHandover(ops[i - 1]?.section, section)) {
        this.addChip(y, section === 'redeemscript' ? this.handoverLabels.p2sh : this.handoverLabels.witness, 'handover');
        y += CHIP_H + BOX_GAP;
        handovers--;
      }
      const box: Box = { x: PAD, y, width: 0, height: 0, label: this.sectionLabels[section] };
      this.boxes.push(box);
      y += BOX_PAD;
      const laid = this.placeHexSection(i, y);
      i = laid.next;
      y = laid.bottom + BOX_PAD;
      box.width = laid.right + BOX_PAD - box.x;
      box.height = y - box.y;
      maxRight = Math.max(maxRight, box.x + box.width);
      y += BOX_GAP;
    }
    // an empty redeem script has no blocks, but its handover still happens: show the chip and an empty box
    if (this.program.emptyRedeem && handovers) {
      this.addChip(y, this.handoverLabels.p2sh, 'handover');
      y += CHIP_H + BOX_GAP;
      const label = $localize`:@@script-debugger.section.redeemscript-empty:Redeem script (empty)`;
      const width = label.length * LABEL_CHAR_W + 40;
      this.boxes.push({ x: PAD, y, width, height: 2 * BOX_PAD, label });
      maxRight = Math.max(maxRight, PAD + width);
      y += 2 * BOX_PAD + BOX_GAP;
    }
    const last = steps[steps.length - 1];
    if (last?.result) {
      this.addChip(y, last.result === 'valid' ? this.endLabels.valid : this.endLabels.invalid, last.result);
      y += CHIP_H + BOX_GAP;
    }
    for (const chip of this.chips) {
      maxRight = Math.max(maxRight, chip.x + chip.width);
    }
    this.svgWidth = maxRight + PAD;
    this.svgHeight = y - BOX_GAP + PAD;
  }

  // the ops drawn as one at op i: a folded run of not-executed ops, else just that op
  private blockOps(i: number): number[] {
    const run = this.expandedFolds.has(i) ? undefined : this.foldRuns.get(i);
    return run ? Array.from({ length: run }, (_, k) => i + k) : [i];
  }

  private placeHexSection(start: number, top: number): HexSection {
    const section = layoutHexSection(this.program.ops, start, top, i => this.blockOps(i), {
      left: PAD + BOX_PAD,
      bytesPerRow: this.bytesPerRow,
      cellW: this.cellW,
      rowH: this.rowH,
      segH: this.segH,
      emptyW: this.textWidth(HEX_EMPTY_LABEL, this.hexFont, true) + HEX_EMPTY_PAD,
    });
    for (const hexBlock of section.blocks) {
      const block: Block = { ...hexBlock, notExecuted: this.notExecutedOps.has(hexBlock.ops[0]) };
      this.blocks.push(block);
      block.ops.forEach(index => this.blockByOp.set(index, block));
    }
    return section;
  }

  private addChip(y: number, label: string, kind: Chip['kind']): void {
    this.chips.push({ x: PAD + BOX_PAD, y, width: this.textWidth(label, CHIP_FONT) + 24, label, kind, step: -1 });
  }

  private findPinnedSection(scrollTop: number): CodeLine | null {
    for (let i = Math.floor(scrollTop / this.lineH) - 1; i >= 0; i--) {
      if (this.lines[i]?.section) {
        return this.lines[i];
      }
    }
    return null;
  }

  // pick the lines (and the pinned section), or the blocks and boxes, within RENDER_MARGIN of the script pane's visible part; true when that changed
  private updateWindow(): boolean {
    const pane = this.scriptPane?.nativeElement;
    const top = (pane?.scrollTop ?? 0) - RENDER_MARGIN;
    const bottom = (pane?.scrollTop ?? 0) + (pane?.clientHeight || 400) + RENDER_MARGIN;
    if (this.view === 'code') {
      const first = Math.max(0, Math.floor(top / this.lineH));
      const end = Math.min(this.lines.length, Math.ceil(bottom / this.lineH));
      const pinned = this.findPinnedSection(pane?.scrollTop ?? 0);
      const pinnedChanged = pinned !== this.pinnedSection;
      this.pinnedSection = pinned;
      if (pinnedChanged || this.visibleLines[0] !== this.lines[first] || this.visibleLines.length !== end - first || !this.visibleLines.length) {
        this.visibleLines = this.lines.slice(first, end);
        this.windowTop = first * this.lineH;
        this.cd.markForCheck();
        return true;
      }
      return false;
    }
    // blocks are laid out top to bottom, so binary search for the first one reaching into the window
    let lo = 0;
    let hi = this.blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.blocks[mid].y + this.blocks[mid].height < top) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    let end = lo;
    while (end < this.blocks.length && this.blocks[end].y <= bottom) {
      end++;
    }
    if (this.visibleBlocks[0] !== this.blocks[lo] || this.visibleBlocks.length !== end - lo || !this.visibleBlocks.length) {
      this.visibleBlocks = this.blocks.slice(lo, end);
      this.visibleBoxes = this.boxes.filter(box => box.y <= bottom && box.y + box.height >= top);
      this.cd.markForCheck();
      return true;
    }
    return false;
  }

  ngAfterViewChecked(): void {
    const pane = this.scriptPane?.nativeElement ?? null;
    if (pane !== this.measuredPane) {
      this.measuredPane = pane;
      if (this.measure()) {
        this.rebuild();
        this.cd.detectChanges();
      }
    }
    this.positionTooltip();
    this.positionCard();
  }

  private positionTooltip(): void {
    const tooltip = this.tooltipEl?.nativeElement;
    const pane = this.scriptPane?.nativeElement;
    const anchor = this.anchor;
    if (tooltip && pane && anchor) {
      tooltip.style.setProperty('--room', `${pane.clientWidth - 2 * TOOLTIP_MARGIN}px`);
      this.placeHexTooltip(tooltip, pane, anchor);
    }
  }

  // puts the hover card under the hovered element, or above it when there is no room below, and inside the pane's width
  private positionCard(): void {
    const el = this.cardEl?.nativeElement;
    const pane = this.scriptPane?.nativeElement;
    const card = this.card;
    if (!el || !pane || !card) {
      return;
    }
    el.style.setProperty('--room', `${pane.clientWidth - 2 * TOOLTIP_MARGIN}px`);
    const below = card.bottom + CARD_GAP;
    const fitsBelow = below + el.offsetHeight <= pane.scrollTop + pane.clientHeight - TOOLTIP_EDGE;
    const above = card.top - CARD_GAP - el.offsetHeight;
    const maxLeft = pane.scrollLeft + pane.clientWidth - el.offsetWidth - TOOLTIP_MARGIN;
    el.style.top = `${fitsBelow || above < pane.scrollTop ? below : above}px`;
    el.style.left = `${Math.max(pane.scrollLeft + TOOLTIP_MARGIN, Math.min(card.left, maxLeft))}px`;
  }

  private placeHexTooltip(tooltip: HTMLElement, pane: HTMLElement, anchor: { x: number, y: number, h: number }): void {
    const block = this.currentBlock;
    const bottom = Math.max(this.svgHeight, pane.clientHeight) - TOOLTIP_EDGE;
    let top = anchor.y - tooltip.offsetHeight - HEX_TOOLTIP_GAP;
    if (top < TOOLTIP_EDGE) {
      top = Math.min(anchor.y + (block?.height ?? anchor.h) + HEX_TOOLTIP_GAP, bottom - tooltip.offsetHeight);
    }
    const minLeft = pane.scrollLeft + TOOLTIP_MARGIN;
    const maxLeft = pane.scrollLeft + pane.clientWidth - tooltip.offsetWidth - TOOLTIP_MARGIN;
    const centre = this.hexMarker?.x ?? anchor.x;
    const left = Math.max(minLeft, Math.min(centre - tooltip.offsetWidth / 2, maxLeft));
    tooltip.style.top = `${Math.max(TOOLTIP_EDGE, top)}px`;
    tooltip.style.left = `${left}px`;
  }

  private currentIndentOffset(): number {
    if (!this.isMobile || this.view !== 'code') {
      return 0;
    }
    const hiddenLevels = Math.max(0, this.lines[this.currentLine].indent - VISIBLE_INDENT);
    return hiddenLevels * INDENT_CHARS * this.codeCharWidth();
  }

  private codeCharWidth(): number {
    return this.textWidth('0', this.codeFont, true) || this.codeFont * MONO_CHAR_RATIO;
  }

  private scrollToCurrent(): void {
    if (this.stackScroll) {
      this.stackScroll.nativeElement.scrollTop = 0; // keep the top of the stack in view
    }
    const pane = this.scriptPane?.nativeElement;
    const anchor = this.anchor;
    const line = this.currentLine;
    const centre = this.view === 'code' ? (line === -1 ? null : (line + 0.5) * this.lineH) : anchor && anchor.y + anchor.h / 2;
    if (pane && typeof centre === 'number' && !this.destroyed) {
      this.paneWidth = pane.clientWidth;
      if (pane.scrollHeight > pane.clientHeight || pane.scrollWidth > pane.clientWidth) {
        pane.scrollTo({
          top: Math.max(0, centre - pane.clientHeight / 2),
          left: this.currentIndentOffset(),
          behavior: scrollBehavior(this.animate && !this.rapid),
        });
      }
    }
    this.updateScrollState();
  }

  // folding or expanding makes new lines: the clicked one must keep its element, or it loses focus and the arrow keys stop
  trackByLine(line: CodeLine): CodeLine | ScriptSection | number {
    return line.kind === 'data' ? line : line.section ?? line.opIndex ?? line;
  }

  trackByIndex(index: number): number {
    return index;
  }

  // by first op, not position: the drawn window slides, so positions shift
  trackByBlock(_: number, block: Block): number {
    return block.ops[0];
  }

  // removed items (fading out): new elements on every step, so their exit animation plays again
  trackByStep = (index: number): string => `${this.index}:${index}`;

  // the rest of the stack: an element is kept while its item doesn't change, and a changed item gets a new one (its enter animation plays)
  trackByItem(_: number, item: StackItem): string {
    return item.k;
  }
}
