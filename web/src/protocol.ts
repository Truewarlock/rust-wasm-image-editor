import type { DocumentState } from './state';

export interface ImageInfo {
  width: number;
  height: number;
  format: 'jpeg' | 'png' | 'webp';
  warnings: string[];
}

export type ExportOptions =
  | { format: 'png' }
  | { format: 'jpeg'; quality: number; /** 0xRRGGBB */ background: number };

/** What the main thread sends. Every request except `init` gets one response with the same ID. */
export type Request =
  | { type: 'init'; module: WebAssembly.Module }
  /** Decodes an image. Layers refer to it by `source`. */
  | { type: 'load'; id: number; source: number; bytes: ArrayBuffer }
  /** Frees all images except these. */
  | { type: 'retain'; id: number; sources: number[] }
  | { type: 'preview'; id: number; state: DocumentState; maxEdge: number }
  | { type: 'export'; id: number; state: DocumentState; options: ExportOptions };

export type Response =
  | { type: 'loaded'; id: number; info: ImageInfo }
  | { type: 'retained'; id: number }
  | { type: 'preview'; id: number; width: number; height: number; pixels: ArrayBuffer }
  | { type: 'exported'; id: number; bytes: ArrayBuffer }
  /** The request failed, and the engine still works. */
  | { type: 'error'; id: number; code: string; message: string }
  /** WebAssembly trapped. This worker must be replaced. */
  | { type: 'crashed'; id: number };
