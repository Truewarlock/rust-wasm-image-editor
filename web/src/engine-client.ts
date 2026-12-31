import type { ExportOptions, ImageInfo, Request, Response } from './protocol';
import type { DocumentState } from './state';

export class EngineFailure extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PreviewFrame {
  width: number;
  height: number;
  pixels: ArrayBuffer;
}

/** The parts of `Worker` used here, so tests can supply their own. */
export interface WorkerLike {
  postMessage(message: Request, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<Response>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

interface Pending {
  resolve(response: Response): void;
  reject(error: EngineFailure): void;
}

interface WaitingPreview {
  state: DocumentState;
  maxEdge: number;
  resolve(frame: PreviewFrame | null): void;
  reject(error: unknown): void;
}

/**
 * Talks to the worker. Opening a picture always uses a worker that never held one, because
 * WebAssembly memory can't shrink. Adding an image to the picture keeps the worker.
 */
export class EngineClient {
  /** Called once per crash, after the worker was replaced. */
  onCrash: () => void = () => {};

  readonly #createWorker: () => WorkerLike;
  readonly #module: WebAssembly.Module;
  readonly #pending = new Map<number, Pending>();
  #worker: WorkerLike;
  #workerUsed = false;
  #nextId = 1;
  #previewRunning = false;
  #waiting: WaitingPreview | null = null;

  constructor(module: WebAssembly.Module, createWorker: () => WorkerLike) {
    this.#module = module;
    this.#createWorker = createWorker;
    this.#worker = this.#start();
  }

  /** Starts a new picture. Transfers `bytes`: the caller can't use them afterwards. */
  async open(bytes: ArrayBuffer, source = 0): Promise<ImageInfo> {
    if (this.#workerUsed) this.#replace(new EngineFailure('cancelled', 'Another image was opened'));
    this.#workerUsed = true;
    return this.add(bytes, source);
  }

  /** Decodes one more image for the current picture. Also transfers `bytes`. */
  async add(bytes: ArrayBuffer, source: number): Promise<ImageInfo> {
    const response = await this.#request((id) => ({ type: 'load', id, source, bytes }), [bytes]);
    if (response.type !== 'loaded') throw unexpected();
    return response.info;
  }

  /** Frees the memory of all images except these. */
  async retain(sources: number[]): Promise<void> {
    await this.#request((id) => ({ type: 'retain', id, sources }));
  }

  /** Resolves to null when a newer state or another image made this preview pointless. */
  preview(state: DocumentState, maxEdge: number): Promise<PreviewFrame | null> {
    return new Promise((resolve, reject) => {
      this.#waiting?.resolve(null);
      this.#waiting = { state, maxEdge, resolve, reject };
      this.#runPreview();
    });
  }

  async export(state: DocumentState, options: ExportOptions): Promise<ArrayBuffer> {
    const response = await this.#request((id) => ({ type: 'export', id, state, options }));
    if (response.type !== 'exported') throw unexpected();
    return response.bytes;
  }

  #runPreview(): void {
    if (this.#previewRunning || !this.#waiting) return;
    const { state, maxEdge, resolve, reject } = this.#waiting;
    const worker = this.#worker;
    this.#waiting = null;
    this.#previewRunning = true;
    this.#request((id) => ({ type: 'preview', id, state, maxEdge }))
      .then(
        (response) => {
          if (response.type !== 'preview') throw unexpected();
          resolve({ width: response.width, height: response.height, pixels: response.pixels });
        },
      )
      .catch((error: unknown) => {
        if (error instanceof EngineFailure && error.code === 'cancelled') resolve(null);
        else reject(error);
      })
      .finally(() => {
        // After a replacement, the flag belongs to the new worker's previews.
        if (worker !== this.#worker) return;
        this.#previewRunning = false;
        this.#runPreview();
      });
  }

  #request(make: (id: number) => Request, transfer: Transferable[] = []): Promise<Response> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#worker.postMessage(make(id), transfer);
    });
  }

  #start(): WorkerLike {
    const worker = this.#createWorker();
    // A terminated worker may still have messages on the way; ignore them.
    worker.onmessage = (event) => {
      if (worker === this.#worker) this.#receive(event.data);
    };
    worker.onerror = () => {
      if (worker === this.#worker) this.#crashed();
    };
    worker.postMessage({ type: 'init', module: this.#module });
    return worker;
  }

  #receive(response: Response): void {
    if (response.type === 'crashed') {
      this.#crashed();
      return;
    }
    const pending = this.#pending.get(response.id);
    this.#pending.delete(response.id);
    if (response.type === 'error') pending?.reject(new EngineFailure(response.code, response.message));
    else pending?.resolve(response);
  }

  #crashed(): void {
    this.#replace(new EngineFailure('crashed', 'The image engine stopped unexpectedly'));
    this.onCrash();
  }

  #replace(reason: EngineFailure): void {
    this.#worker.terminate();
    this.#worker = this.#start();
    this.#workerUsed = false;
    this.#previewRunning = false;
    this.#waiting?.resolve(null);
    this.#waiting = null;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const { reject } of pending) reject(reason);
  }
}

function unexpected(): EngineFailure {
  return new EngineFailure('protocol', 'The worker sent an unexpected response');
}
