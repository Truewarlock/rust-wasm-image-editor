import { readFile } from 'node:fs/promises';
import { beforeAll, expect, test } from 'vitest';
import init, { Editor } from '../src/wasm/engine_wasm.js';

const root = new URL('../..', import.meta.url);
const fixture = (name: string) => readFile(new URL(`fixtures/files/${name}`, root));

beforeAll(async () => {
  await init({ module_or_path: await readFile(new URL('web/src/wasm/engine_wasm_bg.wasm', root)) });
});

test('opens a photo and describes it', async () => {
  const editor = Editor.load(await fixture('gps.jpg'));
  expect(editor.info()).toEqual({ width: 64, height: 48, format: 'jpeg', warnings: [] });
});

test('errors carry a code and a message', () => {
  let error: unknown;
  try {
    Editor.load(new Uint8Array([1, 2, 3]));
  } catch (e) {
    error = e;
  }
  expect(error).toEqual({ code: 'unsupported_format', message: expect.any(String) });
});
