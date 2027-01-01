import { croppedSize, FULL, flip, flipFrame, rotate, singleImage, turnedSize, turnFrame, type Size } from './geometry';
import { DEFAULT_STATE, type DocumentState, type EditState, type Layer, type Rect } from './state';

export const MAX_LAYERS = 20;

/** One image, unedited. */
export const initialDocument = (image: Size): DocumentState => singleImage(image, DEFAULT_STATE);

/** Size after cropping, before the chosen output size. */
export const croppedCanvas = (doc: DocumentState): Size => croppedSize({ ...DEFAULT_STATE, crop: doc.crop }, doc.canvas);

export const documentSize = (doc: DocumentState): Size => doc.resize ?? croppedCanvas(doc);

const swapped = ({ width, height }: Size): Size => ({ width: height, height: width });

/** Turns the whole picture. */
export function rotateDocument(doc: DocumentState, direction: 'left' | 'right'): DocumentState {
  return {
    canvas: swapped(doc.canvas),
    layers: doc.layers.map((l) => ({ ...l, frame: turnFrame(l.frame, direction), edit: rotate(l.edit, direction) })),
    crop: rotate({ ...DEFAULT_STATE, crop: doc.crop }, direction).crop,
    resize: doc.resize && swapped(doc.resize),
  };
}

/** Mirrors the whole picture. */
export function flipDocument(doc: DocumentState, axis: 'h' | 'v'): DocumentState {
  return {
    ...doc,
    layers: doc.layers.map((l) => ({ ...l, frame: flipFrame(l.frame, axis), edit: flip(l.edit, axis) })),
    crop: flip({ ...DEFAULT_STATE, crop: doc.crop }, axis).crop,
  };
}

export function withLayer(doc: DocumentState, id: number, change: Partial<Layer>): DocumentState {
  return { ...doc, layers: doc.layers.map((l) => (l.id === id ? { ...l, ...change } : l)) };
}

export function withEdit(doc: DocumentState, id: number, change: Partial<EditState>): DocumentState {
  return { ...doc, layers: doc.layers.map((l) => (l.id === id ? { ...l, edit: { ...l.edit, ...change } } : l)) };
}

/** A box must hide what is under it, so a layer with boxes becomes fully opaque. */
export function withRedactions(doc: DocumentState, id: number, redactions: readonly Rect[]): DocumentState {
  const next = withEdit(doc, id, { redactions });
  return redactions.length > 0 ? withLayer(next, id, { opacity: 100 }) : next;
}

/** Puts `layer` directly above the layer `below`. */
export function insertAbove(doc: DocumentState, below: number, layer: Layer): DocumentState {
  const at = doc.layers.findIndex((l) => l.id === below) + 1;
  return { ...doc, layers: doc.layers.toSpliced(at === 0 ? doc.layers.length : at, 0, layer) };
}

export function removeLayer(doc: DocumentState, id: number): DocumentState {
  return doc.layers.length > 1 ? { ...doc, layers: doc.layers.filter((l) => l.id !== id) } : doc;
}

/** `by` is 1 for one step up, -1 for one step down. */
export function reorder(doc: DocumentState, id: number, by: 1 | -1): DocumentState {
  const from = doc.layers.findIndex((l) => l.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= doc.layers.length) return doc;
  return { ...doc, layers: doc.layers.toSpliced(from, 1).toSpliced(to, 0, doc.layers[from]!) };
}

/** A new image in the middle of what is shown: unscaled if it fits, otherwise as large as fits. */
export function centredFrame(doc: DocumentState, image: Size): Rect {
  const { width, height } = doc.canvas;
  const shown = doc.crop ?? FULL;
  const scale = Math.min(1, (shown.w * width) / image.width, (shown.h * height) / image.height);
  const [w, h] = [Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale))];
  const start = (from: number, length: number, size: number, own: number) => Math.round((from + length / 2) * size - own / 2) / size;
  return { x: start(shown.x, shown.w, width, w), y: start(shown.y, shown.h, height, h), w: w / width, h: h / height };
}

/** The engine accepts no layer longer than this, in canvas sizes. */
const MAX_LENGTH = 100;

/** The layer's frame at one image pixel per canvas pixel, or as near as allowed, around the same centre. */
export function unscaledFrame(doc: DocumentState, layer: Layer, image: Size): Rect {
  const natural = croppedSize(layer.edit, image);
  const { width, height } = doc.canvas;
  const scale = Math.min(1, (MAX_LENGTH * width) / natural.width, (MAX_LENGTH * height) / natural.height);
  const [w, h] = [(natural.width * scale) / width, (natural.height * scale) / height].map((v) => Math.min(v, MAX_LENGTH)) as [number, number];
  const start = (from: number, length: number, own: number, size: number) => Math.round((from + (length - own) / 2) * size) / size;
  return { x: start(layer.frame.x, layer.frame.w, w, width), y: start(layer.frame.y, layer.frame.h, h, height), w, h };
}

/** Where the layer's whole image would be on the canvas, including parts that aren't shown. */
export function wholeFrame({ frame, edit }: Layer): Rect {
  const part = edit.crop;
  if (!part) return frame;
  const [w, h] = [frame.w / part.w, frame.h / part.h];
  return { x: frame.x - part.x * w, y: frame.y - part.y * h, w, h };
}

/** `rect` in fractions of `within`; both are given in the same coordinates. */
export function relativeTo(rect: Rect, within: Rect): Rect {
  return { x: (rect.x - within.x) / within.w, y: (rect.y - within.y) / within.h, w: rect.w / within.w, h: rect.h / within.h };
}

/**
 * A copy of `layer` that shows only `area`, given in fractions of its whole image, at the same
 * place. Null if the area lies outside the part the layer shows.
 */
export function copyArea(layer: Layer, area: Rect, image: Size, id: number): Layer | null {
  const { width, height } = turnedSize(layer.edit, image);
  const shown = layer.edit.crop ?? FULL;
  // Whole image pixels, so that an unscaled copy isn't resampled.
  const span = (start: number, length: number, low: number, long: number, size: number) => {
    const from = Math.round(Math.max(start, low) * size);
    return [from / size, (Math.round(Math.min(start + length, low + long) * size) - from) / size] as const;
  };
  const [x, w] = span(area.x, area.w, shown.x, shown.w, width);
  const [y, h] = span(area.y, area.h, shown.y, shown.h, height);
  if (w <= 0 || h <= 0) return null;
  const whole = wholeFrame(layer);
  // Boxes well outside the area can't show in the copy.
  const near = (r: Rect) => r.x < x + w + 0.01 && r.x + r.w > x - 0.01 && r.y < y + h + 0.01 && r.y + r.h > y - 0.01;
  return {
    ...layer,
    id,
    frame: { x: whole.x + x * whole.w, y: whole.y + y * whole.h, w: w * whole.w, h: h * whole.h },
    edit: { ...layer.edit, crop: { x, y, w, h }, redactions: layer.edit.redactions.filter(near) },
  };
}

/** The topmost visible layer at a point of the canvas. */
export function layerAt(doc: DocumentState, x: number, y: number): Layer | undefined {
  return doc.layers.findLast(({ visible, frame: f }) => visible && x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.h);
}
