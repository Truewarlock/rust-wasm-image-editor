import type { DocumentState, EditState, Rect } from './state';

export type Size = { width: number; height: number };
export type Handle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

const turnRight = ({ x, y, w, h }: Rect): Rect => ({ x: Math.max(0, 1 - y - h), y: x, w: h, h: w });
const turnLeft = ({ x, y, w, h }: Rect): Rect => ({ x: y, y: Math.max(0, 1 - x - w), w: h, h: w });
const mirrorH = (r: Rect): Rect => ({ ...r, x: Math.max(0, 1 - r.x - r.w) });
const mirrorV = (r: Rect): Rect => ({ ...r, y: Math.max(0, 1 - r.y - r.h) });

function moveRects(state: EditState, move: (r: Rect) => Rect): Pick<EditState, 'redactions' | 'crop'> {
  return { redactions: state.redactions.map(move), crop: state.crop && move(state.crop) };
}

/** Like the rectangles above, but for places that may lie outside the canvas. */
export function turnFrame({ x, y, w, h }: Rect, direction: 'left' | 'right'): Rect {
  return direction === 'right' ? { x: 1 - y - h, y: x, w: h, h: w } : { x: y, y: 1 - x - w, w: h, h: w };
}

export function flipFrame(r: Rect, axis: 'h' | 'v'): Rect {
  return axis === 'h' ? { ...r, x: 1 - r.x - r.w } : { ...r, y: 1 - r.y - r.h };
}

/** Turns what the user sees. The flips swap, because the engine turns first and flips afterwards. */
export function rotate(state: EditState, direction: 'left' | 'right'): EditState {
  const right = direction === 'right';
  return {
    ...state,
    ...moveRects(state, right ? turnRight : turnLeft),
    quarterTurns: ((state.quarterTurns + (right ? 1 : 3)) % 4) as EditState['quarterTurns'],
    flipH: state.flipV,
    flipV: state.flipH,
    resize: state.resize && { width: state.resize.height, height: state.resize.width },
  };
}

export function flip(state: EditState, axis: 'h' | 'v'): EditState {
  return axis === 'h'
    ? { ...state, ...moveRects(state, mirrorH), flipH: !state.flipH }
    : { ...state, ...moveRects(state, mirrorV), flipV: !state.flipV };
}

/** Size after turning, before cropping. */
export function turnedSize(state: EditState, image: Size): Size {
  return state.quarterTurns % 2 === 1 ? { width: image.height, height: image.width } : { width: image.width, height: image.height };
}

/** A document with one image, edited as `edit` says. */
export function singleImage(image: Size, edit: EditState, source = 0): DocumentState {
  return {
    canvas: turnedSize(edit, image),
    layers: [{ id: 0, source, visible: true, opacity: 100, frame: FULL, edit: { ...edit, crop: null, resize: null } }],
    crop: edit.crop,
    resize: edit.resize,
  };
}

/** Size after cropping, rounded the way the engine does it. */
export function croppedSize(state: EditState, image: Size): Size {
  const turned = turnedSize(state, image);
  if (!state.crop) return turned;
  const span = (start: number, length: number, size: number) => {
    const from = clamp(Math.round(start * size), 0, size - 1);
    return Math.max(clamp(Math.round((start + length) * size), 0, size), from + 1) - from;
  };
  return { width: span(state.crop.x, state.crop.w, turned.width), height: span(state.crop.y, state.crop.h, turned.height) };
}

export function outputSize(state: EditState, image: Size): Size {
  return state.resize ?? croppedSize(state, image);
}

/** Most pixels a file can have. */
export const MAX_PIXELS = 50_000_000;
const MAX_SIDE = 16384;

/** Other side for a given width or height, keeping the shape of `size`. */
export function proportional(size: Size, known: Partial<Size>): Size {
  const side = (v: number) => clamp(Math.round(v), 1, MAX_SIDE);
  return known.width !== undefined
    ? { width: known.width, height: side((known.width * size.height) / size.width) }
    : { width: side((known.height! * size.width) / size.height), height: known.height! };
}

/** The size with this width and the shape of `size`, or the largest one allowed if that is too big. */
export function proportionalWithin(size: Size, width: number): Size {
  const ratio = size.width / size.height;
  let w = Math.max(1, Math.floor(Math.min(width, MAX_SIDE * ratio, Math.sqrt(MAX_PIXELS * ratio))));
  let result = proportional(size, { width: w });
  // Rounding the height up can still go just over the limit.
  while (w > 1 && result.width * result.height > MAX_PIXELS) result = proportional(size, { width: --w });
  return result;
}

export function moveRect(rect: Rect, dx: number, dy: number): Rect {
  return { ...rect, x: clamp(rect.x + dx, 0, 1 - rect.w), y: clamp(rect.y + dy, 0, 1 - rect.h) };
}

/** Moves a rectangle that may leave the picture, but keeps `min` of it in sight. */
export function moveFree(rect: Rect, dx: number, dy: number, min: number): Rect {
  return { ...rect, x: clamp(rect.x + dx, min - rect.w, 1 - min), y: clamp(rect.y + dy, min - rect.h, 1 - min) };
}

/** Longest side that a rectangle that may leave the picture can be given. One that is already longer may stay so. */
export const FREE_MAX = 20;

/**
 * Drags one handle. The opposite side stays put and the rectangle stays inside the image, unless `free`.
 * `ratio` is width divided by height in fractions, or null for any shape.
 */
export function resizeRect(rect: Rect, handle: Handle, dx: number, dy: number, ratio: number | null, min: Rect['w'], free = false): Rect {
  const [west, east, north, south] = ['w', 'e', 'n', 's'].map((side) => handle.includes(side)) as [boolean, boolean, boolean, boolean];
  const right = rect.x + rect.w;
  const bottom = rect.y + rect.h;
  let w = rect.w + (east ? dx : west ? -dx : 0);
  let h = rect.h + (south ? dy : north ? -dy : 0);
  const maxW = free ? Math.max(FREE_MAX, rect.w) : west ? right : 1 - rect.x;
  const maxH = free ? Math.max(FREE_MAX, rect.h) : north ? bottom : 1 - rect.y;
  if (ratio !== null) {
    if (!east && !west) w = h * ratio;
    else if (!north && !south) h = w / ratio;
    else w = Math.max(w, h * ratio);
    const smallest = Math.max(min, min * ratio);
    w = clamp(w, Math.min(smallest, maxW, maxH * ratio), Math.min(maxW, maxH * ratio));
    h = w / ratio;
  } else {
    w = clamp(w, Math.min(min, maxW), maxW);
    h = clamp(h, Math.min(min, maxH), maxH);
  }
  return { x: west ? right - w : rect.x, y: north ? bottom - h : rect.y, w, h };
}

/** The largest centred part of `rect` with the given shape. */
export function withRatio(rect: Rect, ratio: number): Rect {
  const w = Math.min(rect.w, rect.h * ratio);
  const h = w / ratio;
  return { x: rect.x + (rect.w - w) / 2, y: rect.y + (rect.h - h) / 2, w, h };
}
