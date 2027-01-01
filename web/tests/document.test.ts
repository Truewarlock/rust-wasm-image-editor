import { expect, test } from 'vitest';
import {
  centredFrame, copyArea, flipDocument, initialDocument, insertAbove, layerAt, removeLayer, reorder, rotateDocument, unscaledFrame,
  wholeFrame, withRedactions,
} from '../src/document';
import { moveFree, resizeRect } from '../src/geometry';
import { DEFAULT_STATE, type DocumentState, type Layer, type Rect } from '../src/state';

const base = initialDocument({ width: 200, height: 100 });
const layer = (id: number, change: Partial<Layer> = {}): Layer => ({ ...base.layers[0]!, id, ...change });
const ids = (doc: DocumentState) => doc.layers.map((l) => l.id);

function expectRect(actual: Rect, expected: Rect) {
  for (const key of ['x', 'y', 'w', 'h'] as const) expect(actual[key]).toBeCloseTo(expected[key], 10);
}

test('turning and flipping the picture can be undone by doing the opposite', () => {
  const frame = { x: -0.2, y: 0.5, w: 0.6, h: 0.9 };
  const doc: DocumentState = {
    ...insertAbove(base, 0, layer(1, { frame, edit: { ...DEFAULT_STATE, crop: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } } })),
    crop: { x: 0.1, y: 0, w: 0.5, h: 0.5 },
    resize: { width: 50, height: 25 },
  };
  const right = rotateDocument(doc, 'right');
  expect(right.canvas).toEqual({ width: 100, height: 200 });
  expect(right.resize).toEqual({ width: 25, height: 50 });
  expectRect(right.layers[1]!.frame, { x: -0.4, y: -0.2, w: 0.9, h: 0.6 });
  // Exactly the canvas, or the engine can't use its single-image path.
  expect(right.layers[0]!.frame).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  for (const back of [
    rotateDocument(right, 'left'),
    flipDocument(flipDocument(doc, 'h'), 'h'),
    flipDocument(flipDocument(doc, 'v'), 'v'),
    flipDocument(flipDocument(rotateDocument(right, 'right'), 'h'), 'v'),
  ]) {
    expectRect(back.layers[1]!.frame, frame);
    expectRect(back.layers[1]!.edit.crop!, doc.layers[1]!.edit.crop!);
    expectRect(back.crop!, doc.crop!);
    expect(back.canvas).toEqual(doc.canvas);
  }
});

test('layers are inserted, reordered and removed', () => {
  let doc = insertAbove(insertAbove(base, 0, layer(1)), 0, layer(2));
  expect(ids(doc)).toEqual([0, 2, 1]);
  doc = reorder(doc, 0, 1);
  expect(ids(doc)).toEqual([2, 0, 1]);
  expect(reorder(doc, 1, 1)).toBe(doc);
  expect(reorder(doc, 2, -1)).toBe(doc);
  expect(ids(removeLayer(doc, 0))).toEqual([2, 1]);
  expect(removeLayer(base, 0)).toBe(base);
});

test('new images are centred on whole pixels and only made smaller when needed', () => {
  expectRect(centredFrame(base, { width: 51, height: 20 }), { x: 75 / 200, y: 0.4, w: 51 / 200, h: 0.2 });
  expectRect(centredFrame(base, { width: 400, height: 400 }), { x: 0.25, y: 0, w: 0.5, h: 1 });
  const cropped = { ...base, crop: { x: 0.5, y: 0, w: 0.5, h: 1 } };
  expectRect(centredFrame(cropped, { width: 20, height: 20 }), { x: 0.7, y: 0.4, w: 0.1, h: 0.2 });
  const large = layer(1, { frame: centredFrame(base, { width: 400, height: 400 }) });
  expectRect(unscaledFrame(base, large, { width: 400, height: 400 }), { x: -0.5, y: -1.5, w: 2, h: 4 });
});

test('a copied area stays in place, on whole pixels, also when copied again', () => {
  const image = { width: 200, height: 100 };
  const copy = copyArea(base.layers[0]!, { x: 0.101, y: 0.2, w: 0.3, h: 0.399 }, image, 5)!;
  expectRect(copy.edit.crop!, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  expectRect(copy.frame, copy.edit.crop!);
  expectRect(wholeFrame(copy), { x: 0, y: 0, w: 1, h: 1 });

  const moved = { ...copy, frame: { ...copy.frame, x: 0.5 } };
  const again = copyArea(moved, { x: 0.2, y: 0, w: 0.8, h: 0.4 }, image, 6)!;
  expectRect(again.edit.crop!, { x: 0.2, y: 0.2, w: 0.2, h: 0.2 });
  expectRect(again.frame, { x: 0.6, y: 0.2, w: 0.2, h: 0.2 });
  expect(copyArea(moved, { x: 0.6, y: 0.7, w: 0.2, h: 0.2 }, image, 7)).toBeNull();
});

test('a copy takes along the redactions that reach into it', () => {
  const near = { x: 0.3, y: 0.3, w: 0.2, h: 0.2 };
  const far = { x: 0.8, y: 0.8, w: 0.1, h: 0.1 };
  const covered = withRedactions(base, 0, [near, far]).layers[0]!;
  expect(copyArea(covered, { x: 0, y: 0, w: 0.4, h: 0.4 }, { width: 200, height: 100 }, 1)!.edit.redactions).toEqual([near]);
});

test('a redaction makes its layer fully opaque', () => {
  const faint = { ...base, layers: [layer(0, { opacity: 40 })] };
  expect(withRedactions(faint, 0, [{ x: 0, y: 0, w: 1, h: 1 }]).layers[0]!.opacity).toBe(100);
  expect(withRedactions(faint, 0, []).layers[0]!.opacity).toBe(40);
});

test('the topmost visible layer is found under a point', () => {
  const small = { x: 0.5, y: 0.5, w: 0.2, h: 0.2 };
  const doc = { ...base, layers: [layer(0), layer(1, { frame: small }), layer(2, { frame: small, visible: false })] };
  expect(layerAt(doc, 0.6, 0.6)?.id).toBe(1);
  expect(layerAt(doc, 0.1, 0.1)?.id).toBe(0);
  expect(layerAt(doc, 1.1, 0.1)).toBeUndefined();
});

test('a free rectangle may leave the picture but never entirely', () => {
  const rect = { x: 0.4, y: 0.4, w: 0.2, h: 0.2 };
  expectRect(moveFree(rect, 5, -5, 0.01), { x: 0.99, y: -0.19, w: 0.2, h: 0.2 });
  expectRect(resizeRect(rect, 'se', 1, 1, null, 0.01, true), { x: 0.4, y: 0.4, w: 1.2, h: 1.2 });
  expectRect(resizeRect(rect, 'nw', -0.8, 0, 1, 0.01, true), { x: -0.4, y: -0.4, w: 1, h: 1 });
});

test('the original size of a huge image on a tiny canvas stays within what the engine accepts', () => {
  const tiny = initialDocument({ width: 32, height: 24 });
  for (const image of [{ width: 4000, height: 3000 }, { width: 16384, height: 20 }, { width: 20, height: 16384 }]) {
    const frame = unscaledFrame(tiny, layer(1, { frame: centredFrame(tiny, image) }), image);
    for (const v of Object.values(frame)) expect(Math.abs(v)).toBeLessThanOrEqual(100);
    expect((frame.w * 32) / (frame.h * 24)).toBeCloseTo(image.width / image.height, 6);
  }
});
