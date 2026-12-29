import { EngineClient } from './engine-client';
import wasmUrl from './wasm/engine_wasm_bg.wasm?url';

/** Compiles once; every worker gets the compiled module, so opening an image fetches no WebAssembly. */
export async function startEngine(): Promise<EngineClient> {
  const module = await WebAssembly.compileStreaming(fetch(wasmUrl));
  return new EngineClient(module, () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }));
}
