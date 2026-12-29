import { beforeEach, describe, expect, test, vi } from 'vitest';
import { EngineClient } from '../src/engine-client';
import type { ImageInfo } from '../src/protocol';
import { DEFAULT_STATE, type EditState } from '../src/state';
import { compile, fixture, ScriptedWorker, ThreadWorker } from './helpers';

const exposure = (value: number): EditState => ({ ...DEFAULT_STATE, exposure: value });
const info: ImageInfo = { width: 4, height: 4, format: 'png', warnings: [] };

describe('message handling', () => {
  let workers: ScriptedWorker[];
  let client: EngineClient;
  const current = () => workers.at(-1)!;

  beforeEach(() => {
    workers = [];
    client = new EngineClient({} as WebAssembly.Module, () => {
      const worker = new ScriptedWorker();
      workers.push(worker);
      return worker;
    });
  });

  async function openImage() {
    const opened = client.open(new ArrayBuffer(1));
    current().answer({ type: 'loaded', id: current().sent.at(-1)!.id, info });
    await opened;
  }
  const frame = (id: number, width: number) =>
    ({ type: 'preview', id, width, height: 1, pixels: new ArrayBuffer(4) }) as const;

  test('responses are matched by ID, in any order', async () => {
    await openImage();
    const first = client.export(exposure(1), { format: 'png' });
    const second = client.export(exposure(2), { format: 'png' });
    const [a, b] = current().sent.slice(-2);
    current().answer({ type: 'exported', id: b!.id, bytes: new ArrayBuffer(2) });
    current().answer({ type: 'exported', id: a!.id, bytes: new ArrayBuffer(1) });
    expect((await first).byteLength).toBe(1);
    expect((await second).byteLength).toBe(2);
  });

  test('one preview runs at a time, and only the newest waiting state is kept', async () => {
    await openImage();
    const results = [0.1, 0.2, 0.3, 0.4].map((v) => client.preview(exposure(v), 100));
    const previews = () => current().sent.filter((m) => m.type === 'preview');
    expect(previews()).toHaveLength(1);
    current().answer(frame(previews()[0]!.id, 1));
    await results[0];
    await vi.waitFor(() => expect(previews()).toHaveLength(2));
    expect(previews()[1]).toMatchObject({ state: { exposure: 0.4 } });
    current().answer(frame(previews()[1]!.id, 4));
    expect((await Promise.all(results)).map((r) => r?.width)).toEqual([1, undefined, undefined, 4]);
    expect(previews()).toHaveLength(2);
  });

  test('a preview of the previous image is ignored', async () => {
    await openImage();
    const old = client.preview(exposure(1), 100);
    const waiting = client.preview(exposure(2), 100);
    const [oldWorker, oldId] = [current(), current().sent.at(-1)!.id];
    await openImage();
    expect(oldWorker.terminated).toBe(true);
    expect(workers).toHaveLength(2);
    oldWorker.answer(frame(oldId, 99));
    expect(await old).toBeNull();
    expect(await waiting).toBeNull();
    const next = client.preview(exposure(3), 100);
    current().answer(frame(current().sent.at(-1)!.id, 7));
    expect((await next)?.width).toBe(7);
  });

  test('a failed preview does not block the next one', async () => {
    await openImage();
    const failing = client.preview(exposure(9), 100);
    current().answer({ type: 'error', id: current().sent.at(-1)!.id, code: 'invalid_state', message: 'no' });
    await expect(failing).rejects.toMatchObject({ code: 'invalid_state' });
    const next = client.preview(exposure(1), 100);
    await vi.waitFor(() => expect(current().sent.at(-1)).toMatchObject({ state: { exposure: 1 } }));
    current().answer(frame(current().sent.at(-1)!.id, 5));
    expect((await next)?.width).toBe(5);
  });

  test('a worker that fails to run counts as a crash', async () => {
    const crashed = vi.fn();
    client.onCrash = crashed;
    const opening = client.open(new ArrayBuffer(1));
    current().onerror?.({} as ErrorEvent);
    await expect(opening).rejects.toMatchObject({ code: 'crashed' });
    expect(crashed).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(2);
  });
});

describe('real engine', () => {
  test('opens, previews and exports', async () => {
    const client = new EngineClient(await compile('src/wasm'), () => new ThreadWorker());
    expect(await client.open(await fixture('gps.jpg'))).toEqual({ width: 64, height: 48, format: 'jpeg', warnings: [] });
    const turned = await client.preview({ ...DEFAULT_STATE, quarterTurns: 1 }, 32);
    expect(turned).toMatchObject({ width: 24, height: 32 });
    expect(turned!.pixels.byteLength).toBe(24 * 32 * 4);

    const png = await client.export(DEFAULT_STATE, { format: 'png' });
    expect([...new Uint8Array(png, 1, 3)]).toEqual([...new TextEncoder().encode('PNG')]);
    const jpeg = await client.export(DEFAULT_STATE, { format: 'jpeg', quality: 80, background: 0xffffff });
    expect([...new Uint8Array(jpeg, 0, 3)]).toEqual([0xff, 0xd8, 0xff]);

    expect(await client.open(await fixture('damaged-profile.png'))).toMatchObject({ warnings: ['color_profile_ignored'] });
  });

  test('errors have the documented codes and the engine keeps working', async () => {
    const client = new EngineClient(await compile('src/wasm'), () => new ThreadWorker());
    const crashed = vi.fn();
    client.onCrash = crashed;
    for (const [name, code] of [['huge.png', 'too_large'], ['cmyk.jpg', 'unsupported_format']] as const) {
      await expect(client.open(await fixture(name))).rejects.toMatchObject({ code });
    }
    await expect(client.open((await fixture('plain.png')).slice(0, 300))).rejects.toMatchObject({ code: 'corrupt_file' });
    await expect(client.preview(DEFAULT_STATE, 100)).rejects.toMatchObject({ code: 'invalid_state' });

    await client.open(await fixture('plain.png'));
    const bad = [
      exposure(Number.NaN),
      exposure(3),
      { ...DEFAULT_STATE, crop: { x: 0, y: 0, w: 0, h: 1 } },
      { exposure: 1 } as EditState,
    ];
    for (const state of bad) {
      await expect(client.export(state, { format: 'png' })).rejects.toMatchObject({ code: 'invalid_state' });
    }
    await expect(
      client.export(DEFAULT_STATE, { format: 'jpeg', quality: 0, background: 0 }),
    ).rejects.toMatchObject({ code: 'invalid_state' });
    expect(await client.preview(DEFAULT_STATE, 100)).toMatchObject({ width: 64 });
    expect(crashed).not.toHaveBeenCalled();
  });

  test('recovers from a real WebAssembly trap', async () => {
    const client = new EngineClient(await compile('e2e/crash-wasm'), () => new ThreadWorker());
    const crashed = vi.fn();
    client.onCrash = crashed;
    await client.open(await fixture('plain.png'));
    await expect(client.preview(exposure(1.25), 100)).rejects.toMatchObject({ code: 'crashed' });
    expect(crashed).toHaveBeenCalledOnce();
    await client.open(await fixture('plain.png'));
    expect(await client.preview(exposure(1), 100)).toMatchObject({ width: 64, height: 48 });
  });
});
