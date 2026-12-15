import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, HostBinding, Input, NgZone, OnChanges, OnDestroy, OnInit, Output, SimpleChanges, ViewChild } from '@angular/core';
import { AddressBlockGroup, forceSats } from '@components/address-blocks/address-blocks.utils';
import { BlockSelection } from '@components/address-blocks/address-blocks.component';
import { fromEvent, merge, Subscription } from 'rxjs';

const OVERSCAN = 2;
const GLIDE_MS = 220;
const WHEEL_IDLE_MS = 140;
const DRAG_THRESHOLD = 5;
// How far ahead a flick is projected when the pointer is released.
const FLICK_MS = 120;
// Moving this fraction of a slot is enough to reach the next block.
const MIN_STEP = 0.2;

const ACTIVE_GAP = 12;
// Width of a block, side included, relative to its face, as drawn by the block-cube mixin.
const CUBE_RATIO = 1.16;
const REGULAR_SIZES = { active: 80, inactive: 48, slot: 86, inset: 20 };
const COMPACT_SIZES = { active: 76, inactive: 42, slot: 68, inset: 12 };

interface RailItem {
  group: AddressBlockGroup;
  x: number;
  size: number;
  emphasis: number; // 1 for the centered block, 0 for the inactive ones
  gap: number | null;
  afterPending: boolean;
}

// Compact version of the address blocks strip, shown in its place while it sticks below the site header.
@Component({
  selector: 'app-address-blocks-rail',
  templateUrl: './address-blocks-rail.component.html',
  styleUrls: ['./address-blocks-rail.component.scss'],
  standalone: false,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddressBlocksRailComponent implements OnInit, OnChanges, OnDestroy {
  @Input() groups: AddressBlockGroup[] = [];
  @Input() selectedGroup: string | null = null;
  @Input() loading = false;
  @Input() fullyLoaded = false;
  @Input() blockBackground: string;
  @Input() pendingBackground: string;
  @Output() selectGroup = new EventEmitter<BlockSelection>();
  @Output() loadMore = new EventEmitter<void>();

  @HostBinding('class.stuck') stuck = false;
  readonly forceSats = forceSats;
  items: RailItem[] = [];
  loadingX = 0;
  dragging = false;
  @ViewChild('strip', { static: true }) strip: ElementRef<HTMLElement>;

  private subscriptions = new Subscription();
  private stripObserver: ResizeObserver;
  private halfWidth = 0;
  private sizes = REGULAR_SIZES;
  private loadRequested = false;

  // Index of the centered block, fractional while the rail moves.
  private position = 0;
  private glide: { from: number; to: number; carry: number; start: number } | null = null;
  private shift = 0;
  // Keeps the blocks where they were when loading more of them changes the shift, until the next glide.
  private carry = 0;
  private glideFrame = 0;
  private restoreFocus = false;
  private gestureStart: number | null = null;
  private wheelTimer: ReturnType<typeof setTimeout>;
  private pointer: { id: number; startX: number; startPosition: number; lastX: number; lastTime: number; velocity: number } | null = null;
  private suppressClick = false;

  constructor(
    private elementRef: ElementRef<HTMLElement>,
    private cd: ChangeDetectorRef,
    private zone: NgZone,
  ) {}

  ngOnInit(): void {
    const strip = this.strip.nativeElement;
    // Moving the rail only refreshes this component, not the whole address page.
    this.zone.runOutsideAngular(() => {
      this.stripObserver = new ResizeObserver(() => {
        this.halfWidth = strip.clientWidth / 2;
        this.sizes = window.innerWidth <= 700 ? COMPACT_SIZES : REGULAR_SIZES;
        this.render();
        this.updateStuck();
      });
      this.stripObserver.observe(strip);
      this.subscriptions.add(merge(fromEvent(window, 'scroll', { passive: true }), fromEvent(window, 'resize')).subscribe(() => this.updateStuck()));
      this.subscriptions.add(fromEvent<PointerEvent>(strip, 'pointerdown').subscribe(event => this.onPointerDown(event)));
      this.subscriptions.add(fromEvent<PointerEvent>(strip, 'pointermove').subscribe(event => this.onPointerMove(event)));
      this.subscriptions.add(fromEvent<PointerEvent>(strip, 'pointerup').subscribe(event => this.onPointerEnd(event, true)));
      this.subscriptions.add(fromEvent<PointerEvent>(strip, 'pointercancel').subscribe(event => this.onPointerEnd(event, false)));
      this.subscriptions.add(fromEvent<PointerEvent>(strip, 'lostpointercapture').subscribe(event => {
        // Touches start captured by the block, which loses them to the strip when the drag begins.
        if (event.target === strip) {
          this.onPointerEnd(event, false);
        }
      }));
      this.subscriptions.add(fromEvent(strip, 'dragstart').subscribe(event => event.preventDefault()));
      this.subscriptions.add(fromEvent<WheelEvent>(strip, 'wheel', { passive: false }).subscribe(event => this.onWheel(event)));
      this.subscriptions.add(fromEvent<KeyboardEvent>(strip, 'keydown').subscribe(event => this.onKeydown(event)));
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.groups) {
      this.loadRequested = false;
      this.keepPosition(changes.groups.previousValue ?? []);
    }
    if (changes.groups || changes.fullyLoaded) {
      this.carry = this.shift - this.edgeShift();
    }
    if (changes.selectedGroup || changes.groups || changes.fullyLoaded) {
      const index = this.selectedIndex;
      if (index >= 0 && this.gestureStart === null) {
        if (changes.groups && !changes.groups.previousValue?.length) {
          this.position = index;
          this.carry = 0;
        } else {
          this.glideTo(index);
        }
      }
    }
    this.updateItems();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.stripObserver?.disconnect();
    cancelAnimationFrame(this.glideFrame);
    clearTimeout(this.wheelTimer);
  }

  private updateStuck(): void {
    const host = this.elementRef.nativeElement;
    const { position, top } = getComputedStyle(host);
    const stuck = position === 'sticky' && host.getBoundingClientRect().top <= parseFloat(top) + 0.5;
    if (stuck !== this.stuck) {
      this.stuck = stuck;
      this.zone.run(() => this.cd.markForCheck());
      if (stuck) {
        this.loadMoreIfNearEnd();
      }
    }
  }

  private get selectedIndex(): number {
    return this.groups.findIndex(group => group.id === this.selectedGroup);
  }

  // Stay on the same block when groups are added or removed before it.
  private keepPosition(previous: AddressBlockGroup[]): void {
    const index = Math.max(0, Math.min(previous.length - 1, Math.round(this.position)));
    const newIndex = this.groups.findIndex(group => group.id === previous[index]?.id);
    const shift = newIndex >= 0 ? newIndex - index : 0;
    this.position += shift;
    if (this.glide) {
      this.glide.from += shift;
      this.glide.to += shift;
    }
    if (this.gestureStart !== null) {
      this.gestureStart += shift;
    }
    if (this.pointer) {
      this.pointer.startPosition += shift;
    }
    this.position = Math.max(0, Math.min(this.groups.length - 1, this.position));
  }

  private offset(distance: number): number {
    const { active, slot } = this.sizes;
    const firstSlot = active / 2 + ACTIVE_GAP + slot / 2;
    const steps = Math.abs(distance);
    return Math.sign(distance) * (steps <= 1 ? steps * firstSlot : firstSlot + (steps - 1) * slot);
  }

  private faceSize(distance: number): number {
    const { active, inactive } = this.sizes;
    return inactive + (active - inactive) * Math.max(0, 1 - Math.abs(distance));
  }

  // At both ends of the history the blocks stay still and the selection moves between the edge
  // and the center, so no half of the rail is left empty.
  private edgeShift(): number {
    const last = this.groups.length - 1;
    const position = Math.max(0, Math.min(last, this.position));
    const limit = this.halfWidth - this.sizes.inset;
    const startRoom = -limit - this.offset(-position) + this.faceSize(position) * CUBE_RATIO / 2;
    if (startRoom < 0 || !this.fullyLoaded) {
      return Math.min(0, startRoom);
    }
    const endRoom = limit - this.offset(last - position) - this.faceSize(last - position) * CUBE_RATIO / 2;
    return Math.min(startRoom, Math.max(0, endRoom));
  }

  private updateItems(): void {
    const reach = this.halfWidth + OVERSCAN * this.sizes.slot;
    const shift = this.shift = this.edgeShift() + this.carry;
    const selected = this.selectedIndex;
    this.items = [];
    this.groups.forEach((group, index) => {
      const distance = index - this.position;
      const x = this.offset(distance) + shift;
      // The selected block stays rendered so it can always take the focus.
      if (Math.abs(x) > reach && index !== selected) {
        return;
      }
      const size = this.faceSize(distance);
      const afterPending = index > 0 && group.status.confirmed && !this.groups[index - 1].status.confirmed;
      const previousEdge = this.offset(distance - 1) + shift + this.faceSize(distance - 1) * CUBE_RATIO / 2;
      this.items.push({
        group, x, size, afterPending,
        emphasis: Math.max(0, 1 - 2 * Math.abs(distance)),
        gap: afterPending || group.skippedBlocks > 0 ? (previousEdge + x - size * CUBE_RATIO / 2) / 2 : null,
      });
    });
    this.loadingX = this.offset(this.groups.length - this.position) + shift;
  }

  private render(): void {
    this.updateItems();
    this.cd.detectChanges();
  }

  private glideTo(index: number): void {
    if (this.glide ? this.glide.to === index && this.glide.carry === this.carry : this.position === index && !this.carry) {
      return;
    }
    const focused = document.activeElement;
    this.restoreFocus ||= this.strip.nativeElement.contains(focused) && focused.matches(':focus-visible');
    const reach = Math.ceil(2 * this.halfWidth / this.sizes.slot) + OVERSCAN;
    const from = Math.max(index - reach, Math.min(index + reach, this.position));
    const start = matchMedia('(prefers-reduced-motion: reduce)').matches ? -Infinity : performance.now();
    this.glide = { from, to: index, carry: this.carry, start };
    cancelAnimationFrame(this.glideFrame);
    this.zone.runOutsideAngular(() => this.glideFrame = requestAnimationFrame(() => this.advanceGlide()));
  }

  private advanceGlide(): void {
    const { from, to, carry, start } = this.glide;
    const progress = Math.max(0, Math.min(1, (performance.now() - start) / GLIDE_MS));
    const remaining = Math.pow(1 - progress, 3);
    this.position = progress === 1 ? to : to + (from - to) * remaining;
    this.carry = carry * remaining;
    if (progress < 1) {
      this.render();
      this.glideFrame = requestAnimationFrame(() => this.advanceGlide());
      return;
    }
    this.glide = null;
    this.render();
    if (this.restoreFocus) {
      this.restoreFocus = false;
      this.strip.nativeElement.querySelector<HTMLElement>('.activity-block.selected')?.focus({ preventScroll: true });
    }
  }

  private stopGlide(): void {
    cancelAnimationFrame(this.glideFrame);
    this.glide = null;
  }

  private select(index: number, moveFocus = false, repeat = false): void {
    const id = this.groups[index]?.id;
    if (!id) {
      return;
    }
    this.glideTo(index);
    if (repeat || id !== this.selectedGroup) {
      this.zone.run(() => this.selectGroup.emit({ id, moveFocus }));
    }
    this.loadMoreIfNearEnd();
  }

  private moveTo(position: number): void {
    const last = this.groups.length - 1;
    // Resist being pulled past either end.
    this.position = position < 0 ? position / 4 : position > last ? last + (position - last) / 4 : position;
    this.render();
    this.loadMoreIfNearEnd();
  }

  private startGesture(): void {
    this.stopGlide();
    this.gestureStart = Math.round(this.position);
    this.loadRequested = false;
  }

  private endGesture(landing: number): void {
    const start = this.gestureStart;
    this.gestureStart = null;
    let index = Math.round(landing);
    if (index === start && Math.abs(landing - start) > MIN_STEP) {
      index += Math.sign(landing - start);
    }
    index = Math.max(0, Math.min(this.groups.length - 1, index));
    this.select(index);
    this.render();
  }

  private cancelGesture(): void {
    this.gestureStart = null;
    this.glideTo(Math.max(0, this.selectedIndex));
    this.render();
  }

  // Load older activity when the user gets close to the end, like the transaction list does.
  private loadMoreIfNearEnd(): void {
    if (!this.loading && !this.fullyLoaded && !this.loadRequested
      && this.loadingX < this.halfWidth + this.sizes.slot) {
      this.loadRequested = true;
      this.zone.run(() => this.loadMore.emit());
    }
  }

  onBlockClick(event: MouseEvent, id: string): void {
    const fromKeyboard = event.detail === 0;
    if (this.suppressClick && !fromKeyboard) {
      return;
    }
    if (!fromKeyboard) {
      // Safari doesn't focus buttons on click, and the arrow keys need the focus.
      (event.currentTarget as HTMLElement).focus({ preventScroll: true });
    }
    this.select(this.groups.findIndex(group => group.id === id), fromKeyboard, true);
  }

  private onKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !this.groups.length) {
      return;
    }
    const last = this.groups.length - 1;
    const current = this.glide?.to ?? Math.round(this.position);
    const target = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: last }[event.key];
    if (target === undefined) {
      return;
    }
    event.preventDefault();
    this.restoreFocus = true;
    const index = Math.max(0, Math.min(last, target));
    this.select(index);
    this.restoreFocus = !!this.glide;
  }

  private onWheel(event: WheelEvent): void {
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    const delta = horizontal ? event.deltaX : event.shiftKey ? event.deltaY : 0;
    if (!delta || event.ctrlKey || this.pointer || !this.groups.length) {
      return;
    }
    event.preventDefault();
    if (this.gestureStart === null) {
      this.startGesture();
    }
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? delta * 16 : delta;
    this.moveTo(Math.max(0, Math.min(this.groups.length - 1, this.position + pixels / this.sizes.slot)));
    clearTimeout(this.wheelTimer);
    this.wheelTimer = setTimeout(() => this.endGesture(this.position), WHEEL_IDLE_MS);
  }

  private onPointerDown(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0) {
      return;
    }
    this.suppressClick = false;
    if (this.gestureStart !== null) {
      clearTimeout(this.wheelTimer);
      this.cancelGesture();
    }
    this.pointer = { id: event.pointerId, startX: event.clientX, startPosition: this.position, lastX: event.clientX, lastTime: event.timeStamp, velocity: 0 };
  }

  private onPointerMove(event: PointerEvent): void {
    const pointer = this.pointer;
    if (event.pointerId !== pointer?.id) {
      return;
    }
    if (!(event.buttons & 1)) {
      this.onPointerEnd(event, false);
      return;
    }
    if (!this.dragging) {
      if (Math.abs(event.clientX - pointer.startX) < DRAG_THRESHOLD || !this.groups.length) {
        return;
      }
      this.startGesture();
      this.dragging = true;
      this.suppressClick = true;
      pointer.startX = event.clientX;
      pointer.startPosition = this.position;
      this.strip.nativeElement.setPointerCapture(event.pointerId);
    }
    const elapsed = event.timeStamp - pointer.lastTime;
    if (elapsed > 0) {
      pointer.velocity = 0.6 * (event.clientX - pointer.lastX) / elapsed + 0.4 * pointer.velocity;
      pointer.lastX = event.clientX;
      pointer.lastTime = event.timeStamp;
    }
    this.moveTo(pointer.startPosition + (pointer.startX - event.clientX) / this.sizes.slot);
  }

  private onPointerEnd(event: PointerEvent, released: boolean): void {
    const pointer = this.pointer;
    if (event.pointerId !== pointer?.id) {
      return;
    }
    this.pointer = null;
    if (!this.dragging) {
      return;
    }
    this.dragging = false;
    if (released) {
      const velocity = event.timeStamp - pointer.lastTime < 80 ? pointer.velocity : 0;
      this.endGesture(this.position - velocity * FLICK_MS / this.sizes.slot);
    } else {
      this.cancelGesture();
    }
  }

  // Fewer decimals than in the regular strip, to fit the narrower block.
  btcDigits(net: number): string {
    const btc = Math.abs(net) / 100_000_000;
    if (btc < 9.9995) {
      return '1.2-3';
    }
    if (btc < 99.995) {
      return '1.2-2';
    }
    return btc < 999.95 ? '1.1-1' : '1.0-0';
  }

  isLong(net: number): boolean {
    return Math.abs(net) >= 9_999.5 * 100_000_000;
  }
}
