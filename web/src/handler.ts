import type { Request, Response } from './protocol';
import init, { Editor } from './wasm/engine_wasm.js';

type Post = (response: Response, transfer?: Transferable[]) => void;

function isEngineError(error: unknown): error is { code: string; message: string } {
  return typeof error === 'object' && error !== null && 'code' in error && 'message' in error
    && typeof error.code === 'string' && !(error instanceof Error);
}

/** The worker's logic, apart from the worker itself so that it can also be tested in Node. */
export function createHandler(post: Post): (request: Request) => Promise<void> {
  let editor: Editor | null = null;
  let ready: Promise<unknown> = Promise.reject(new Error('init must come first'));
  ready.catch(() => {});

  function handle(request: Exclude<Request, { type: 'init' }>): void {
    const { id } = request;
    if (request.type === 'load') {
      editor?.free();
      editor = null;
      editor = Editor.load(new Uint8Array(request.bytes));
      post({ type: 'loaded', id, info: editor.info() });
      return;
    }
    if (!editor) {
      post({ type: 'error', id, code: 'invalid_state', message: 'No image is open' });
      return;
    }
    if (request.type === 'preview') {
      const frame = editor.preview(request.state, request.maxEdge);
      const { width, height } = frame;
      const pixels = ownBuffer(frame.into_rgba());
      post({ type: 'preview', id, width, height, pixels }, [pixels]);
      return;
    }
    const { options, state } = request;
    const bytes = ownBuffer(
      options.format === 'png'
        ? editor.export_png(state)
        : editor.export_jpeg(state, options.quality, options.background),
    );
    post({ type: 'exported', id, bytes }, [bytes]);
  }

  return async (request) => {
    if (request.type === 'init') {
      ready = init({ module_or_path: request.module });
      ready.catch(() => {});
      return;
    }
    try {
      await ready;
      handle(request);
    } catch (error) {
      if (isEngineError(error)) {
        post({ type: 'error', id: request.id, code: error.code, message: error.message });
      } else {
        // Anything the engine didn't return itself is a trap; its memory can't be trusted now.
        post({ type: 'crashed', id: request.id });
      }
    }
  };
}

/** wasm-bindgen returns a copy. Make sure of it, because WebAssembly memory must never be sent. */
function ownBuffer(bytes: Uint8Array): ArrayBuffer {
  const { buffer } = bytes;
  if (buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && buffer.byteLength === bytes.byteLength) {
    return buffer;
  }
  return bytes.slice().buffer as ArrayBuffer;
}
