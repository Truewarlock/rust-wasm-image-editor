import { HANDLES, moveFree, moveRect, resizeRect, type Handle } from './geometry';
import type { Rect } from './state';

export interface OverlayView {
  kind: 'crop' | 'redact' | 'move' | 'copy';
  /** Where the overlay lies, in fractions of the picture. All other rectangles are fractions of this. */
  area: Rect;
  /** What a single rectangle is called. Redaction boxes are numbered instead. */
  name: string;
  rects: readonly Rect[];
  active: number;
  /** Dims everything outside, or null for no dimming. */
  crop: Rect | null;
  /** Fixed shape as width divided by height in fractions, or null. */
  ratio: number | null;
  /** Smallest side, as a fraction. */
  min: number;
}

export interface OverlayEvents {
  change(index: number, rect: Rect): void;
  commit(): void;
  cancel(): void;
  select(index: number): void;
  /** A new rectangle was started on empty space. Returns its index, or null if there can't be more. */
  create(rect: Rect): number | null;
  remove(index: number): void;
  /** A click that didn't drag anything, in fractions of the overlay. */
  click(x: number, y: number): void;
}

const CLICK_DISTANCE = 4;
const percent = (v: number) => `${v * 100}%`;

function place(element: HTMLElement, rect: Rect): void {
  element.style.left = percent(rect.x);
  element.style.top = percent(rect.y);
  element.style.width = percent(rect.w);
  element.style.height = percent(rect.h);
}

/** Rectangles over the picture that can be moved and resized by mouse, touch and keyboard. */
export class Overlay {
  readonly #root: HTMLElement;
  readonly #events: OverlayEvents;
  readonly #shade = document.createElement('div');
  readonly #hole = document.createElement('div');
  #boxes: HTMLElement[] = [];
  #view: OverlayView | null = null;
  #dragging = false;

  constructor(root: HTMLElement, events: OverlayEvents) {
    this.#root = root;
    this.#events = events;
    this.#shade.className = 'shade';
    this.#hole.className = 'hole';
    this.#shade.append(this.#hole);
    root.append(this.#shade);
    root.addEventListener('pointerdown', (event) => this.#pointerDown(event));
    root.addEventListener('keydown', (event) => this.#keyDown(event));
    root.addEventListener('keyup', () => this.#commitUnlessDragging());
    root.addEventListener('focusout', () => this.#commitUnlessDragging());
    root.addEventListener('focusin', (event) => {
      const index = this.#indexOf(event.target);
      if (index >= 0) this.#events.select(index);
    });
  }

  show(view: OverlayView | null): void {
    this.#view = view;
    this.#root.hidden = view === null;
    if (!view) return;
    place(this.#root, view.area);
    this.#root.classList.toggle('drawing', view.kind === 'redact');
    this.#shade.hidden = view.crop === null;
    if (view.crop) place(this.#hole, view.crop);
    while (this.#boxes.length > view.rects.length) this.#boxes.pop()!.remove();
    while (this.#boxes.length < view.rects.length) this.#boxes.push(this.#makeBox());
    view.rects.forEach((rect, index) => {
      const box = this.#boxes[index]!;
      place(box, rect);
      box.classList.toggle('active', index === view.active);
      const name = view.kind !== 'redact' ? view.name : `Redaction box ${index + 1}`;
      const at = [rect.x, rect.y, rect.w, rect.h].map((v) => Math.round(v * 100));
      box.setAttribute('aria-label', `${name}: left ${at[0]}%, top ${at[1]}%, width ${at[2]}%, height ${at[3]}%`);
    });
  }

  focus(index: number): void {
    this.#boxes[index]?.focus();
  }

  #makeBox(): HTMLElement {
    const box = document.createElement('div');
    box.className = 'box';
    box.tabIndex = 0;
    box.setAttribute('role', 'group');
    box.setAttribute('aria-describedby', 'rect-help');
    for (const handle of HANDLES) {
      const element = document.createElement('div');
      element.className = `handle ${handle}`;
      element.dataset['handle'] = handle;
      box.append(element);
    }
    this.#root.append(box);
    return box;
  }

  #indexOf(target: EventTarget | null): number {
    return this.#boxes.findIndex((box) => target instanceof Node && box.contains(target));
  }

  #pointerDown(event: PointerEvent): void {
    const view = this.#view;
    if (!view || event.button !== 0 || this.#dragging) return;
    const bounds = this.#root.getBoundingClientRect();
    const free = view.kind === 'move';
    const limit = (v: number) => (free ? v : Math.min(Math.max(v, 0), 1));
    const fraction = (e: PointerEvent) => ({
      x: limit((e.clientX - bounds.left) / bounds.width),
      y: limit((e.clientY - bounds.top) / bounds.height),
    });
    const start = fraction(event);
    let index = this.#indexOf(event.target);
    let handle = (event.target as HTMLElement).dataset['handle'] as Handle | undefined;
    let rect = view.rects[index];
    const drawing = !rect;
    if (!rect) {
      if (free) this.#events.click(start.x, start.y);
      if (view.kind !== 'redact') return;
      rect = { x: Math.min(start.x, 1 - view.min), y: Math.min(start.y, 1 - view.min), w: view.min, h: view.min };
      const created = this.#events.create(rect);
      if (created === null) return;
      index = created;
    }
    const original = rect;
    event.preventDefault();
    this.#dragging = true;
    this.#root.setPointerCapture(event.pointerId);
    this.focus(index);

    let moved = false;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      moved ||= Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) >= CLICK_DISTANCE;
      if (!moved) return;
      const now = fraction(e);
      const [dx, dy] = [now.x - start.x, now.y - start.y];
      if (drawing) {
        // Drawn towards any side, from the point where the pointer went down.
        handle = `${dy < 0 ? 'n' : 's'}${dx < 0 ? 'w' : 'e'}`;
        const point = { x: original.x, y: original.y, w: 0, h: 0 };
        this.#events.change(index, resizeRect(point, handle, dx, dy, null, view.min));
      } else if (handle) {
        this.#events.change(index, resizeRect(original, handle, dx, dy, view.ratio, view.min, free));
      } else {
        this.#events.change(index, free ? moveFree(original, dx, dy, view.min) : moveRect(original, dx, dy));
      }
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      this.#root.removeEventListener('pointermove', move);
      this.#root.removeEventListener('pointerup', end);
      this.#root.removeEventListener('pointercancel', end);
      this.#dragging = false;
      // A plain click on empty space shouldn't leave a tiny box behind.
      if (drawing && !moved) this.#events.cancel();
      else this.#events.commit();
      if (free && !moved && !handle && e.type === 'pointerup') this.#events.click(start.x, start.y);
    };
    this.#root.addEventListener('pointermove', move);
    this.#root.addEventListener('pointerup', end);
    this.#root.addEventListener('pointercancel', end);
  }

  #keyDown(event: KeyboardEvent): void {
    const view = this.#view;
    const index = this.#indexOf(event.target);
    const rect = view?.rects[index];
    if (!view || !rect || this.#dragging || event.ctrlKey || event.metaKey || event.altKey) return;
    if ((event.key === 'Delete' || event.key === 'Backspace') && (view.kind === 'redact' || view.kind === 'move')) {
      event.preventDefault();
      this.#events.remove(index);
      return;
    }
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction) return;
    event.preventDefault();
    const [dx, dy] = [direction[0]! * 0.01, direction[1]! * 0.01];
    const next = event.shiftKey
      ? resizeRect(rect, dx !== 0 ? 'e' : 's', dx, dy, view.ratio, view.min, view.kind === 'move')
      : view.kind === 'move' ? moveFree(rect, dx, dy, view.min) : moveRect(rect, dx, dy);
    this.#events.change(index, next);
  }

  #commitUnlessDragging(): void {
    if (!this.#dragging) this.#events.commit();
  }
}
