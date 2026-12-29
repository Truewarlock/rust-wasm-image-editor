import { readFile } from 'node:fs/promises';
import { Worker as NodeWorker } from 'node:worker_threads';
import type { WorkerLike } from '../src/engine-client';
import type { Request, Response } from '../src/protocol';

const root = new URL('../..', import.meta.url);

export async function fixture(name: string): Promise<ArrayBuffer> {
  return new Uint8Array(await readFile(new URL(`fixtures/files/${name}`, root))).buffer;
}

export async function compile(folder: 'src/wasm' | 'e2e/crash-wasm'): Promise<WebAssembly.Module> {
  return WebAssembly.compile(await readFile(new URL(`web/${folder}/engine_wasm_bg.wasm`, root)));
}

/** A worker that only records what it is sent; the test answers by hand. */
export class ScriptedWorker implements WorkerLike {
  onmessage: ((event: MessageEvent<Response>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly sent: Exclude<Request, { type: 'init' }>[] = [];
  terminated = false;

  postMessage(message: Request): void {
    if (message.type !== 'init') this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  answer(response: Response): void {
    this.onmessage?.({ data: response } as MessageEvent<Response>);
  }
}

/** The real worker logic and the real WebAssembly, on a Node worker thread. */
export class ThreadWorker implements WorkerLike {
  onmessage: ((event: MessageEvent<Response>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly #thread = new NodeWorker(new URL('./thread.mjs', import.meta.url));

  constructor() {
    this.#thread.on('message', (data: Response) => this.onmessage?.({ data } as MessageEvent<Response>));
    this.#thread.on('error', () => this.onerror?.({} as ErrorEvent));
  }
  postMessage(message: Request, transfer: Transferable[] = []): void {
    this.#thread.postMessage(message, transfer as ArrayBuffer[]);
  }
  terminate(): void {
    void this.#thread.terminate();
  }
}
