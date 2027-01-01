import { expect, test } from 'vitest';
import { croppedSize, flip, FREE_MAX, MAX_PIXELS, moveRect, proportional, proportionalWithin, resizeRect, rotate, withRatio } from '../src/geometry';
import { History } from '../src/history';
import { DEFAULT_STATE, type EditState, type Rect } from '../src/state';

const rect: Rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
const state: EditState = { ...DEFAULT_STATE, crop: rect, redactions: [rect], resize: { width: 30, height: 20 } };

function expectRect(actual: Rect | null, expected: Rect) {
  for (const key of ['x', 'y', 'w', 'h'] as const) expect(actual![key]).toBeCloseTo(expected[key], 10);
}

/** Where the engine puts the source point (x, y): turn first, then flip. */
function shown(s: EditState, x: number, y: number): [number, number] {
  for (let i = 0; i < s.quarterTurns; i++) [x, y] = [1 - y, x];
  return [s.flipH ? 1 - x : x, s.flipV ? 1 - y : y];
}

test('rectangles stay on the same content through any sequence of turns and flips', () => {
  const steps = [
    (s: EditState) => rotate(s, 'right'),
    (s: EditState) => rotate(s, 'left'),
    (s: EditState) => flip(s, 'h'),
    (s: EditState) => flip(s, 'v'),
  ];
  for (let sequence = 0; sequence < 4 ** 5; sequence++) {
    let s = state;
    for (let i = 0, rest = sequence; i < 5; i++, rest >>= 2) s = steps[rest & 3]!(s);
    const [ax, ay] = shown(s, rect.x, rect.y);
    const [bx, by] = shown(s, rect.x + rect.w, rect.y + rect.h);
    const expected = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(ax - bx), h: Math.abs(ay - by) };
    expectRect(s.crop, expected);
    expectRect(s.redactions[0]!, expected);
  }
});

test('turning swaps the chosen size, and four turns change nothing', () => {
  expect(rotate(state, 'right').resize).toEqual({ width: 20, height: 30 });
  const turned = [1, 2, 3, 4].reduce((s) => rotate(s, 'right'), state);
  expectRect(turned.crop, rect);
  expect(turned).toMatchObject({ quarterTurns: 0, flipH: false, flipV: false });
});

test('sizes are rounded like the engine does it', () => {
  expect(croppedSize({ ...DEFAULT_STATE, crop: { x: 0.24, y: 0.26, w: 0.3, h: 0.3 } }, { width: 10, height: 10 })).toEqual({ width: 3, height: 3 });
  expect(croppedSize({ ...state, crop: null, quarterTurns: 1 }, { width: 10, height: 20 })).toEqual({ width: 20, height: 10 });
  expect(proportional({ width: 400, height: 300 }, { width: 100 })).toEqual({ width: 100, height: 75 });
  expect(proportional({ width: 400, height: 3 }, { width: 10 })).toEqual({ width: 10, height: 1 });
});

test('rectangles stay inside the image and keep a fixed shape', () => {
  expectRect(moveRect(rect, 5, -5), { ...rect, x: 0.7, y: 0 });
  expectRect(resizeRect(rect, 'nw', -5, 0.1, null, 0.01), { x: 0, y: 0.3, w: 0.4, h: 0.3 });
  expect(resizeRect(rect, 'se', -5, -5, null, 0.01)).toMatchObject({ w: 0.01, h: 0.01 });
  for (const handle of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const) {
    for (const [dx, dy] of [[0.9, 0.9], [-0.9, -0.9], [0.05, -0.02], [-0.9, 0.9]] as const) {
      const r = resizeRect(rect, handle, dx, dy, 1.5, 0.01);
      expect(r.w / r.h).toBeCloseTo(1.5, 9);
      expect(Math.min(r.x, r.y, 1 - r.x - r.w, 1 - r.y - r.h)).toBeGreaterThan(-1e-9);
    }
  }
  expectRect(withRatio({ x: 0, y: 0, w: 1, h: 1 }, 0.5), { x: 0.25, y: 0, w: 0.5, h: 1 });
});

test('a drag is one undo step, and only 100 steps are kept', () => {
  const history = new History<EditState>(DEFAULT_STATE);
  const at = (exposure: number) => ({ ...DEFAULT_STATE, exposure });
  for (const v of [0.1, 0.2, 0.3]) history.change(at(v));
  history.commit();
  history.undo();
  expect(history.state).toEqual(DEFAULT_STATE);
  expect(history.canUndo).toBe(false);
  history.redo();
  expect(history.state.exposure).toBe(0.3);

  history.change(at(0.3));
  history.commit();
  history.undo();
  expect(history.state.exposure).toBe(0);

  for (let i = 1; i <= 150; i++) {
    history.change(at(i));
    history.commit();
  }
  expect(history.canRedo).toBe(false);
  let steps = 0;
  while (history.canUndo) {
    history.undo();
    steps++;
  }
  expect(steps).toBe(100);
  expect(history.state.exposure).toBe(50);
});

test('a size that follows a new crop never goes over the limits', () => {
  expect(proportionalWithin({ width: 400, height: 300 }, 100)).toEqual({ width: 100, height: 75 });
  for (const [width, height] of [[100, 400], [400, 100], [1, 5000], [5000, 1], [333, 334], [1000, 1]] as const) {
    for (const wanted of [1, 7000, 10000, 16384]) {
      const size = proportionalWithin({ width, height }, wanted);
      expect(size.width).toBeGreaterThanOrEqual(1);
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(16384);
      expect(size.width * size.height).toBeLessThanOrEqual(MAX_PIXELS);
      // Still the same shape, to within rounding.
      expect(Math.abs(size.height - Math.max(1, (size.width * height) / width))).toBeLessThanOrEqual(height / width + 1);
    }
  }
});

test('resizing a layer that is already very long does not make it jump', () => {
  const long = { x: -50, y: 0, w: 90, h: 1 };
  expect(resizeRect(long, 'e', 0, 0, null, 0.01, true)).toEqual(long);
  expect(resizeRect(long, 'e', 5, 0, null, 0.01, true).w).toBe(90);
  expect(resizeRect({ ...long, w: 1 }, 'e', 500, 0, null, 0.01, true).w).toBe(FREE_MAX);
});
