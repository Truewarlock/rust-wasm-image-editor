/** Fractions of the image, from 0 to 1. */
export type Rect = { x: number; y: number; w: number; h: number };

export interface EditState {
  readonly quarterTurns: 0 | 1 | 2 | 3;
  readonly flipH: boolean;
  readonly flipV: boolean;
  readonly redactions: readonly Rect[];
  readonly crop: Rect | null;
  readonly resize: { readonly width: number; readonly height: number } | null;
  readonly exposure: number;
  readonly contrast: number;
  readonly saturation: number;
  readonly blur: number;
  readonly sharpen: number;
}

export const DEFAULT_STATE: EditState = {
  quarterTurns: 0,
  flipH: false,
  flipV: false,
  redactions: [],
  crop: null,
  resize: null,
  exposure: 0,
  contrast: 0,
  saturation: 0,
  blur: 0,
  sharpen: 0,
};
