import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, HostBinding, Input, NgZone, OnChanges, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { Transaction } from '@interfaces/electrs.interface';
import { AddressBlockGroup } from '@components/address-blocks/address-blocks.utils';
import { getAddressActivity } from '@app/shared/address-activity.utils';
import { ThemeService } from '@app/services/theme.service';
import { fromEvent, merge, Subscription } from 'rxjs';

const SCALE = 1 / 30;
const WIDTH = 56;
const BAR_X = 6;
const BAR_HEIGHT = 3;
const MIN_BAR = 6;
const GUTTER = 2;
const COLLAPSED_GUTTER = 4;
const DRAG_THRESHOLD = 3;
// Space between the site header and the transaction the page jumps to.
const JUMP_GAP = 8;
const FADE = 40;

interface MinimapRow {
  top: number;
  bottom: number;
  value: number | null;
}

interface MinimapGroup {
  group: AddressBlockGroup;
  top: number;
  bottom: number;
  rows: MinimapRow[];
}

// Miniature of the loaded transactions, like the minimap of a code editor.
@Component({
  selector: 'app-address-minimap',
  templateUrl: './address-minimap.component.html',
  styleUrls: ['./address-minimap.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddressMinimapComponent implements OnInit, OnChanges, OnDestroy {
  @Input() list: HTMLElement;
  @Input() transactions: Transaction[] = [];
  @Input() groups: AddressBlockGroup[] = [];
  @Input() addressKey: string;
  @Input() fullyLoaded = false;

  @HostBinding('class.visible') visible = false;
  @HostBinding('class.open') get open(): boolean { return this.dragging || this.touching; }
  dragging = false;
  touching = false;
  @HostBinding('style.--header-bottom.px') headerBottom = 0;
  hovered: { group: AddressBlockGroup; y: number } | null = null;
  @ViewChild('canvas', { static: true }) canvas: ElementRef<HTMLCanvasElement>;

  private subscriptions = new Subscription();
  private observer: ResizeObserver;
  private measureFrame = 0;
  private drawFrame = 0;
  private items: MinimapGroup[] = [];
  private listHeight = 0;
  private maxValue = 0;
  private colors: Record<string, string> = {};
  private cursorY: number | null = null;
  private pointer: { id: number; startY: number; grab: number } | null = null;

  constructor(
    private elementRef: ElementRef<HTMLElement>,
    private themeService: ThemeService,
    private cd: ChangeDetectorRef,
    private zone: NgZone,
  ) {}

  ngOnInit(): void {
    const host = this.elementRef.nativeElement;
    this.zone.runOutsideAngular(() => {
      this.observer = new ResizeObserver(() => this.scheduleMeasure());
      this.observer.observe(this.list);
      this.observer.observe(host);
      const header = document.querySelector('header.sticky-header');
      if (header) {
        this.observer.observe(header);
      }
      this.subscriptions.add(merge(fromEvent(window, 'scroll', { passive: true }), fromEvent(window, 'resize')).subscribe(() => this.scheduleDraw()));
      this.subscriptions.add(this.themeService.themeState$.subscribe(({ loading }) => {
        if (!loading) {
          this.scheduleMeasure();
        }
      }));
      this.subscriptions.add(fromEvent<PointerEvent>(host, 'pointerdown').subscribe(event => this.onPointerDown(event)));
      this.subscriptions.add(fromEvent<PointerEvent>(host, 'pointermove').subscribe(event => this.onPointerMove(event)));
      this.subscriptions.add(fromEvent<PointerEvent>(host, 'pointerup').subscribe(event => this.onPointerUp(event)));
      this.subscriptions.add(fromEvent(host, 'pointercancel').subscribe(() => this.endDrag()));
      this.subscriptions.add(fromEvent(host, 'lostpointercapture').subscribe(event => {
        // A touch is first captured by the element under the finger, which loses it to the host.
        if (event.target === host) {
          this.endDrag();
        }
      }));
      this.subscriptions.add(fromEvent(host, 'pointerleave').subscribe(() => {
        this.cursorY = null;
        this.scheduleDraw();
      }));
    });
  }

  ngOnChanges(): void {
    this.zone.runOutsideAngular(() => this.scheduleMeasure());
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.observer?.disconnect();
    cancelAnimationFrame(this.measureFrame);
    cancelAnimationFrame(this.drawFrame);
  }

  private scheduleMeasure(): void {
    this.measureFrame ||= requestAnimationFrame(() => {
      this.measureFrame = 0;
      // Keep the scale while dragging, so loading more transactions doesn't move the view from under the cursor.
      if (!this.dragging) {
        this.measure();
      }
      this.draw();
    });
  }

  private scheduleDraw(): void {
    this.drawFrame ||= requestAnimationFrame(() => {
      this.drawFrame = 0;
      this.draw();
    });
  }

  private measure(): void {
    const header = document.querySelector('header.sticky-header');
    const headerBottom = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
    if (headerBottom !== this.headerBottom) {
      this.headerBottom = headerBottom;
      this.zone.run(() => this.cd.markForCheck());
    }
    const style = getComputedStyle(this.elementRef.nativeElement);
    for (const name of ['success', 'red', 'grey', 'fg', 'primary', 'info']) {
      this.colors[name] = style.getPropertyValue(`--${name}`).trim();
    }

    const listRect = this.list.getBoundingClientRect();
    const blocks = this.list.querySelectorAll('app-address-block-group-header');
    const boxes = this.list.querySelectorAll('.tx-page-container');
    if (boxes.length !== this.transactions?.length || blocks.length !== this.groups.length) {
      return; // not rendered yet
    }
    const blockTops = Array.from(blocks, element => element.getBoundingClientRect().top - listRect.top);
    const boxTops = Array.from(boxes, element => element.getBoundingClientRect().top - listRect.top);
    this.listHeight = listRect.height;
    this.maxValue = 0;
    let index = 0;
    this.items = this.groups.map((group, groupIndex) => {
      const bottom = blockTops[groupIndex + 1] ?? listRect.height;
      const rows: MinimapRow[] = [];
      for (let i = 0; i < group.count; i++, index++) {
        const { value } = getAddressActivity(this.transactions[index], [this.addressKey]);
        // Liquid groups have no net amount, as their transactions can mix assets.
        const net = group.net !== null && Number.isFinite(value) ? value : null;
        this.maxValue = Math.max(this.maxValue, Math.abs(net ?? 0));
        rows.push({ top: boxTops[index], bottom: i < group.count - 1 ? boxTops[index + 1] : bottom, value: net });
      }
      return { group, top: blockTops[groupIndex], bottom, rows };
    });
  }

  // Position of the visible part of the list in the minimap, which slides when it doesn't fit.
  private get view(): { top: number; height: number; offset: number; track: number; scrollable: number } {
    const height = this.canvas.nativeElement.clientHeight;
    const content = this.listHeight * SCALE;
    const visible = Math.min(this.listHeight, window.innerHeight - this.headerBottom);
    const track = Math.min(height, content);
    const boxHeight = visible * SCALE;
    const scrollable = this.listHeight - visible;
    const scrolled = this.headerBottom - this.list.getBoundingClientRect().top;
    const progress = scrollable > 0 ? Math.max(0, Math.min(1, scrolled / scrollable)) : 0;
    return { top: progress * (track - boxHeight), height: boxHeight, offset: progress * (content - track), track, scrollable };
  }

  private draw(): void {
    if (!this.canvas.nativeElement.clientHeight) {
      return; // hidden on this screen
    }
    const listRect = this.list.getBoundingClientRect();
    // The scroll position is rounded, so the start of the list can be left a fraction of a pixel below the header.
    const visible = this.items.length > 0 && listRect.top < this.headerBottom + 1 && listRect.bottom > this.headerBottom;
    const view = this.view;
    const hoveredItem = this.cursorY !== null && visible
      ? this.items.find(item => this.cursorY + view.offset >= item.top * SCALE && this.cursorY + view.offset < item.bottom * SCALE) : undefined;
    const label = hoveredItem ? {
      group: hoveredItem.group,
      y: Math.max(10, hoveredItem.top * SCALE - view.offset + 6),
    } : null;
    if (visible !== this.visible || label?.group !== this.hovered?.group || label?.y !== this.hovered?.y) {
      this.visible = visible;
      this.hovered = label;
      this.zone.run(() => this.cd.markForCheck());
    }
    if (!visible) {
      return;
    }

    const canvas = this.canvas.nativeElement;
    const height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(WIDTH * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(WIDTH * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, WIDTH, height);
    const collapsed = this.elementRef.nativeElement.clientWidth < WIDTH;
    const active = this.cursorY !== null || this.dragging;
    for (const item of this.items) {
      const top = item.top * SCALE - view.offset;
      const bottom = item.bottom * SCALE - view.offset;
      if (bottom < 0) {
        continue;
      }
      if (top > height) {
        break;
      }
      const highlighted = item === hoveredItem;
      if (highlighted) {
        ctx.globalAlpha = 0.08;
        ctx.fillStyle = this.colors.fg;
        ctx.fillRect(0, top, WIDTH, bottom - top - 1);
      }
      ctx.globalAlpha = highlighted ? 1 : collapsed ? 0.55 : active ? 0.5 : 0.35;
      ctx.fillStyle = item.group.status.confirmed ? this.colors.primary : this.colors.grey;
      ctx.fillRect(0, top + 1, collapsed ? COLLAPSED_GUTTER : GUTTER, Math.max(1, bottom - top - 3));
      ctx.globalAlpha = highlighted ? 1 : active ? 0.7 : 0.5;
      for (const row of item.rows) {
        const y = (row.top + row.bottom) / 2 * SCALE - view.offset;
        const width = this.barWidth(row.value);
        ctx.fillStyle = !row.value ? this.colors.grey : row.value > 0 ? this.colors.success : this.colors.red;
        ctx.fillRect(row.value < 0 ? WIDTH - width : BAR_X, y - BAR_HEIGHT / 2, width, BAR_HEIGHT);
      }
    }
    if (!this.fullyLoaded) {
      this.fadeEnd(ctx, this.listHeight * SCALE - view.offset);
    }
    ctx.fillStyle = this.colors.info;
    ctx.globalAlpha = this.dragging ? 0.18 : 0.1;
    ctx.fillRect(0, view.top, WIDTH, view.height);
    ctx.globalAlpha = active ? 0.6 : 0.4;
    ctx.strokeStyle = this.colors.info;
    ctx.strokeRect(0.5, view.top + 0.5, WIDTH - 1, view.height - 1);
    ctx.globalAlpha = 1;
  }

  // Logarithmic, as the amounts of an address can differ by orders of magnitude.
  private barWidth(value: number | null): number {
    const max = WIDTH - BAR_X;
    if (!value) {
      return value === null ? max / 2 : MIN_BAR;
    }
    const size = Math.log10(Math.abs(value) + 1) / Math.log10(this.maxValue + 1);
    return MIN_BAR + (max - MIN_BAR) * Math.pow(size, 3);
  }

  // There is more history to load past the end.
  private fadeEnd(ctx: CanvasRenderingContext2D, end: number): void {
    const gradient = ctx.createLinearGradient(0, end - FADE, 0, end);
    gradient.addColorStop(0, 'rgba(0, 0, 0, 0)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 1)');
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = gradient;
    ctx.fillRect(0, end - FADE, WIDTH, FADE);
    ctx.globalCompositeOperation = 'source-over';
  }

  private localY(event: PointerEvent): number {
    return event.clientY - this.canvas.nativeElement.getBoundingClientRect().top;
  }

  private onPointerDown(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0) {
      return;
    }
    event.preventDefault();
    const y = this.localY(event);
    const { top, height } = this.view;
    this.pointer = { id: event.pointerId, startY: y, grab: y >= top && y <= top + height ? y - top : height / 2 };
    this.elementRef.nativeElement.setPointerCapture(event.pointerId);
    if (event.pointerType !== 'mouse') {
      this.cursorY = y;
      this.touching = true;
      this.zone.run(() => this.cd.markForCheck());
      this.scheduleDraw();
    }
  }

  private onPointerMove(event: PointerEvent): void {
    const y = this.localY(event);
    this.cursorY = y;
    if (event.pointerId === this.pointer?.id) {
      if (!this.dragging && Math.abs(y - this.pointer.startY) > DRAG_THRESHOLD) {
        this.setDragging(true);
      }
      if (this.dragging) {
        const { height, track, scrollable } = this.view;
        const progress = track > height ? Math.max(0, Math.min(1, (y - this.pointer.grab) / (track - height))) : 0;
        this.scrollToList(progress * scrollable, 'instant');
      }
    }
    this.scheduleDraw();
  }

  private onPointerUp(event: PointerEvent): void {
    if (event.pointerId === this.pointer?.id && !this.dragging) {
      this.jumpTo((this.localY(event) + this.view.offset) / SCALE);
    }
    this.endDrag();
  }

  private endDrag(): void {
    this.pointer = null;
    if (this.touching) {
      this.touching = false;
      this.zone.run(() => this.cd.markForCheck());
    }
    if (this.dragging) {
      this.setDragging(false);
      this.scheduleMeasure();
    }
  }

  private setDragging(dragging: boolean): void {
    this.dragging = dragging;
    this.zone.run(() => this.cd.markForCheck());
  }

  private jumpTo(position: number): void {
    const item = this.items.find(({ top, bottom }) => position >= top && position < bottom);
    if (!item) {
      return;
    }
    const index = item.rows.findIndex(row => position < row.bottom);
    // The first transaction of a block comes with the header of the block.
    this.scrollToList((index > 0 ? item.rows[index].top : item.top) - JUMP_GAP, 'auto');
  }

  private scrollToList(position: number, behavior: ScrollBehavior): void {
    window.scrollTo({ top: window.scrollY + this.list.getBoundingClientRect().top - this.headerBottom + Math.max(0, position), behavior });
  }
}
