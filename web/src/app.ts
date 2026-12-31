import { button, byId, input, withProgress } from './dom';
import { EngineFailure, type EngineClient } from './engine-client';
import { ExportDialog } from './export-dialog';
import { croppedSize, flip, FULL, outputSize, proportional, rotate, singleImage, turnedSize, withRatio } from './geometry';
import { History } from './history';
import { Overlay } from './overlay';
import type { ImageInfo } from './protocol';
import { DEFAULT_STATE, type EditState, type Rect } from './state';

const PREVIEW_EDGE = 1600;
const MAX_FILE_BYTES = 100_000_000;
const MAX_REDACTIONS = 100;
const SLIDERS = ['exposure', 'contrast', 'saturation', 'blur', 'sharpen'] as const;
const RECT_FIELDS = ['x', 'y', 'w', 'h'] as const;
const RATIOS: Record<string, number> = { '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9 };
const WARNINGS: Record<string, string> = {
  color_profile_ignored: "This image's colour profile could not be read, so colours may look slightly different.",
};

export class App {
  readonly #client: EngineClient;
  readonly #canvas = byId<HTMLCanvasElement>('canvas');
  readonly #overlay: Overlay;
  readonly #dialog: ExportDialog;
  #history = new History();
  #file: File | null = null;
  #info: ImageInfo | null = null;
  /** False after a crash, until the file is opened again. */
  #loaded = false;
  #opening = false;
  #tool: 'crop' | 'redact' | null = null;
  #active = 0;
  #comparing = false;
  #exported: EditState = DEFAULT_STATE;
  #previews = 0;

  constructor(client: EngineClient) {
    this.#client = client;
    client.onCrash = () => this.#crashed();
    this.#dialog = new ExportDialog(client, () => (this.#exported = this.#history.state));
    this.#overlay = new Overlay(byId('overlay'), {
      change: (index, rect) => this.#change(this.#withRect(index, rect)),
      commit: () => this.#commit(),
      cancel: () => {
        this.#history.cancel();
        this.#active = Math.max(0, this.#history.state.redactions.length - 1);
        this.#render();
      },
      select: (index) => {
        if (this.#active === index) return;
        this.#active = index;
        this.#renderControls();
      },
      create: (rect) => {
        const { redactions } = this.#history.state;
        if (redactions.length >= MAX_REDACTIONS) return null;
        this.#active = redactions.length;
        this.#change({ ...this.#history.state, redactions: [...redactions, rect] });
        return this.#active;
      },
      remove: (index) => this.#removeRedaction(index),
    });
    this.#bindOpening();
    this.#bindControls();
    new ResizeObserver(() => this.#layout()).observe(byId('stage'));
    window.addEventListener('beforeunload', (event) => {
      if (this.#hasUnexportedEdits()) event.preventDefault();
    });
    button('open').disabled = false;
    button('open-large').disabled = false;
  }

  // ---- opening ----

  #bindOpening(): void {
    const picker = input('file');
    for (const id of ['open', 'open-large']) button(id).addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      // Cleared so that choosing the same file again also works.
      picker.value = '';
      if (file) void this.#open(file);
    });
    const main = byId('main');
    window.addEventListener('dragover', (event) => {
      event.preventDefault();
      main.classList.add('dropping');
    });
    window.addEventListener('dragleave', (event) => {
      if (!event.relatedTarget) main.classList.remove('dropping');
    });
    window.addEventListener('drop', (event) => {
      event.preventDefault();
      main.classList.remove('dropping');
      const file = event.dataTransfer?.files[0];
      if (file) void this.#open(file);
    });
    window.addEventListener('paste', (event) => {
      const file = event.clipboardData?.files[0];
      if (!file) return;
      event.preventDefault();
      void this.#open(file);
    });
    button('dismiss').addEventListener('click', () => (byId('notice').hidden = true));
    button('reopen').addEventListener('click', () => void this.#reopen());
  }

  async #open(file: File): Promise<void> {
    if (this.#opening || this.#dialog.isOpen) return;
    if (this.#hasUnexportedEdits() && !window.confirm('Open another image? Your edits to this one have not been exported.')) return;
    byId('notice').hidden = true;
    const error = await this.#load(file);
    if (error) {
      // Opening replaced the worker, so bring the previous image back, edits included.
      if (this.#file) await this.#load(this.#file);
      this.#notify(error);
      this.#render();
      return;
    }
    this.#file = file;
    this.#history = new History();
    this.#exported = DEFAULT_STATE;
    this.#tool = null;
    this.#active = 0;
    input('keep-shape').checked = true;
    byId<HTMLSelectElement>('aspect').value = 'free';
    byId('file-name').textContent = file.name;
    for (const id of ['stage', 'panel', 'actions']) byId(id).hidden = false;
    byId('welcome').hidden = true;
    const { width, height, warnings } = this.#info!;
    byId('status').textContent = `Image opened, ${width} by ${height} pixels`;
    const warning = warnings.map((code) => WARNINGS[code] ?? code).join(' ');
    if (warning) this.#notify(warning);
    this.#render();
  }

  /** Returns a message if it failed. */
  async #load(file: File): Promise<string | null> {
    if (file.size > MAX_FILE_BYTES) return 'This file is larger than 100 MB.';
    this.#opening = true;
    this.#loaded = false;
    try {
      const work = file.arrayBuffer().then((bytes) => this.#client.open(bytes));
      this.#info = await withProgress('Opening…', work);
      this.#loaded = true;
      return null;
    } catch (error) {
      if (error instanceof EngineFailure && error.code !== 'crashed') return error.message;
      return 'This image could not be opened.';
    } finally {
      this.#opening = false;
    }
  }

  async #reopen(): Promise<void> {
    if (!this.#file || this.#opening) return;
    byId('notice').hidden = true;
    const error = await this.#load(this.#file);
    if (error) this.#notify(error, true);
    this.#render();
  }

  #crashed(): void {
    // While opening, #load reports the failure instead.
    if (this.#opening) return;
    this.#loaded = false;
    this.#dialog.close();
    this.#notify('The image engine stopped unexpectedly. Your edits are kept.', true);
    this.#renderControls();
  }

  #notify(message: string, offerReopen = false): void {
    byId('notice-text').textContent = message;
    button('reopen').hidden = !offerReopen;
    byId('notice').hidden = false;
  }

  #hasUnexportedEdits(): boolean {
    const state = JSON.stringify(this.#history.state);
    return state !== JSON.stringify(this.#exported) && state !== JSON.stringify(DEFAULT_STATE);
  }

  // ---- editing ----

  #change(state: EditState): void {
    this.#history.change(state);
    this.#render();
  }

  #commit(): void {
    this.#history.commit();
    this.#renderControls();
  }

  #edit(state: EditState): void {
    this.#history.commit();
    this.#history.change(state);
    this.#history.commit();
    this.#render();
  }

  #step(direction: 'undo' | 'redo'): void {
    this.#history[direction]();
    byId<HTMLSelectElement>('aspect').value = 'free';
    this.#render();
  }

  #bindControls(): void {
    const onClick = (id: string, action: () => void) => button(id).addEventListener('click', action);
    const state = () => this.#history.state;
    const aspect = byId<HTMLSelectElement>('aspect');

    onClick('undo', () => this.#step('undo'));
    onClick('redo', () => this.#step('redo'));
    window.addEventListener('keydown', (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || !this.#info || this.#dialog.isOpen) return;
      // Number fields undo their own typing.
      if (event.target instanceof HTMLInputElement && event.target.type === 'number') return;
      event.preventDefault();
      this.#step(event.shiftKey ? 'redo' : 'undo');
    });

    for (const direction of ['left', 'right'] as const) {
      onClick(`rotate-${direction}`, () => {
        aspect.value = 'free';
        this.#edit(rotate(state(), direction));
      });
    }
    onClick('flip-h', () => this.#edit(flip(state(), 'h')));
    onClick('flip-v', () => this.#edit(flip(state(), 'v')));
    onClick('reset', () => this.#edit(DEFAULT_STATE));

    for (const name of SLIDERS) {
      input(name).addEventListener('input', () => this.#change({ ...state(), [name]: input(name).valueAsNumber }));
      input(name).addEventListener('change', () => this.#commit());
    }

    onClick('tool-crop', () => this.#setTool('crop'));
    onClick('tool-redact', () => this.#setTool('redact'));
    aspect.addEventListener('change', () => {
      const ratio = this.#ratio();
      if (ratio !== null) this.#edit(this.#withRect(0, withRatio(state().crop ?? FULL, ratio)));
      this.#render();
    });
    onClick('crop-clear', () => {
      aspect.value = 'free';
      this.#edit(this.#withRect(0, FULL));
    });
    onClick('redact-add', () => {
      const { redactions } = state();
      this.#active = redactions.length;
      this.#edit({ ...state(), redactions: [...redactions, { x: 0.35, y: 0.4, w: 0.3, h: 0.2 }] });
      this.#overlay.focus(this.#active);
    });
    onClick('redact-delete', () => this.#removeRedaction(this.#active));
    for (const field of RECT_FIELDS) {
      const box = input(`rect-${field}`);
      box.addEventListener('change', () => {
        const rect = this.#rects()[this.#active];
        const value = box.valueAsNumber / 100;
        if (rect && Number.isFinite(value)) this.#edit(this.#withRect(this.#active, this.#typedRect(rect, field, value)));
        this.#renderControls(true);
      });
    }

    for (const side of ['width', 'height'] as const) {
      input(side).addEventListener('change', () => this.#typedSize(side));
    }
    onClick('size-clear', () => this.#edit({ ...state(), resize: null }));

    const compare = button('compare');
    const setComparing = (on: boolean) => {
      if (this.#comparing === on) return;
      this.#comparing = on;
      this.#render();
    };
    compare.addEventListener('pointerdown', () => setComparing(true));
    for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'blur', 'keyup']) {
      compare.addEventListener(type, () => setComparing(false));
    }
    compare.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') setComparing(true);
    });

    onClick('export', () => {
      this.#history.commit();
      const size = outputSize(state(), this.#info!);
      this.#dialog.open({ state: singleImage(this.#info!, state()), size, preferPng: this.#info!.format === 'png' });
    });
  }

  #setTool(tool: 'crop' | 'redact'): void {
    this.#history.commit();
    this.#tool = this.#tool === tool ? null : tool;
    this.#active = 0;
    this.#render();
  }

  #rects(): readonly Rect[] {
    if (this.#tool === 'crop') return [this.#history.state.crop ?? FULL];
    return this.#tool === 'redact' ? this.#history.state.redactions : [];
  }

  #withRect(index: number, rect: Rect): EditState {
    const state = this.#history.state;
    if (this.#tool === 'redact') {
      return { ...state, redactions: state.redactions.map((r, i) => (i === index ? rect : r)) };
    }
    const isFull = rect.w >= 1 && rect.h >= 1;
    const next = { ...state, crop: isFull ? null : rect };
    if (!next.resize || !input('keep-shape').checked) return next;
    // Keep the chosen width, and let the height follow the new shape.
    return { ...next, resize: proportional(croppedSize(next, this.#info!), { width: next.resize.width }) };
  }

  #removeRedaction(index: number): void {
    const { redactions } = this.#history.state;
    if (index >= redactions.length) return;
    this.#active = Math.max(0, Math.min(index, redactions.length - 2));
    this.#edit({ ...this.#history.state, redactions: redactions.filter((_, i) => i !== index) });
    if (redactions.length > 1) this.#overlay.focus(this.#active);
    else button('redact-add').focus();
  }

  /** The chosen crop shape in fractions of this image, or null for free. */
  #ratio(): number | null {
    const ratio = RATIOS[byId<HTMLSelectElement>('aspect').value];
    if (ratio === undefined || this.#tool !== 'crop') return null;
    const { width, height } = turnedSize(this.#history.state, this.#info!);
    return (ratio * height) / width;
  }

  #minimum(): number {
    const { width, height } = turnedSize(this.#history.state, this.#info!);
    return Math.min(1, Math.max(0.01, 1 / width, 1 / height));
  }

  #typedRect(rect: Rect, field: (typeof RECT_FIELDS)[number], value: number): Rect {
    const min = this.#minimum();
    const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high);
    if (field === 'x') return { ...rect, x: clamp(value, 0, 1 - rect.w) };
    if (field === 'y') return { ...rect, y: clamp(value, 0, 1 - rect.h) };
    const next = field === 'w' ? { ...rect, w: clamp(value, min, 1 - rect.x) } : { ...rect, h: clamp(value, min, 1 - rect.y) };
    const ratio = this.#ratio();
    if (ratio === null) return next;
    const w = Math.min(field === 'w' ? next.w : next.h * ratio, 1 - rect.x, (1 - rect.y) * ratio);
    return { ...rect, w, h: w / ratio };
  }

  #typedSize(side: 'width' | 'height'): void {
    const state = this.#history.state;
    const value = input(side).valueAsNumber;
    if (Number.isInteger(value) && value >= 1 && value <= 16384) {
      const natural = croppedSize(state, this.#info!);
      const size = input('keep-shape').checked
        ? proportional(natural, { [side]: value })
        : { ...outputSize(state, this.#info!), [side]: value };
      if (size.width * size.height > 50_000_000) {
        this.#notify('That size is over 50 megapixels.');
      } else {
        const isNatural = size.width === natural.width && size.height === natural.height;
        this.#edit({ ...state, resize: isNatural ? null : size });
      }
    }
    this.#renderControls(true);
  }

  // ---- showing ----

  /** What the canvas should show. The tools need the whole picture, not the cropped one. */
  #visibleState(): EditState {
    if (this.#comparing) return DEFAULT_STATE;
    const state = this.#history.state;
    if (!this.#tool) return state;
    // Blur is measured in output pixels, so allow for the missing resize.
    const scale = state.resize ? croppedSize(state, this.#info!).width / state.resize.width : 1;
    return { ...state, crop: null, resize: null, blur: Math.min(50, state.blur * scale) };
  }

  #render(): void {
    this.#renderControls();
    if (!this.#loaded) return;
    this.#layout();
    void this.#renderPreview();
  }

  async #renderPreview(): Promise<void> {
    const stage = byId('stage');
    this.#previews++;
    stage.setAttribute('aria-busy', 'true');
    try {
      const frame = await withProgress('Updating the preview…', this.#client.preview(singleImage(this.#info!, this.#visibleState()), PREVIEW_EDGE));
      if (frame) {
        this.#canvas.width = frame.width;
        this.#canvas.height = frame.height;
        const image = new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height);
        this.#canvas.getContext('2d')!.putImageData(image, 0, 0);
      }
    } catch (error) {
      if (error instanceof EngineFailure && error.code !== 'crashed') this.#notify(error.message);
    } finally {
      if (--this.#previews === 0) stage.removeAttribute('aria-busy');
    }
  }

  /** Fits the picture into the stage. */
  #layout(): void {
    if (!this.#info) return;
    const stage = byId('stage');
    const style = getComputedStyle(stage);
    const room = {
      width: stage.clientWidth - 2 * Number.parseFloat(style.paddingLeft),
      height: stage.clientHeight - 2 * Number.parseFloat(style.paddingTop),
    };
    const size = outputSize(this.#visibleState(), this.#info);
    const scale = Math.min(room.width / size.width, room.height / size.height);
    if (!(scale > 0)) return;
    const frame = byId('frame');
    frame.style.width = `${size.width * scale}px`;
    frame.style.height = `${size.height * scale}px`;
  }

  #renderControls(overwriteFocused = false): void {
    if (!this.#info) return;
    const state = this.#history.state;
    // Don't change a number field while the user is typing in it.
    const setNumber = (id: string, value: number) => {
      if (overwriteFocused || document.activeElement !== input(id)) input(id).value = String(value);
    };
    button('undo').disabled = !this.#history.canUndo;
    button('redo').disabled = !this.#history.canRedo;
    button('export').disabled = !this.#loaded;
    button('compare').disabled = !this.#loaded;

    for (const name of SLIDERS) {
      input(name).value = String(state[name]);
      byId(`${name}-value`).textContent = name === 'exposure' ? state[name].toFixed(2) : String(state[name]);
    }

    const rects = this.#rects();
    this.#active = Math.min(this.#active, Math.max(0, rects.length - 1));
    const rect = rects[this.#active];
    button('tool-crop').setAttribute('aria-pressed', String(this.#tool === 'crop'));
    button('tool-redact').setAttribute('aria-pressed', String(this.#tool === 'redact'));
    byId('crop-options').hidden = this.#tool !== 'crop';
    byId('redact-options').hidden = this.#tool !== 'redact';
    button('crop-clear').disabled = state.crop === null;
    button('redact-add').disabled = state.redactions.length >= MAX_REDACTIONS;
    button('redact-delete').disabled = state.redactions.length === 0;
    byId('rect-fields').hidden = !rect;
    if (rect) {
      byId('rect-title').textContent = this.#tool === 'crop' ? 'Crop area' : `Box ${this.#active + 1} of ${rects.length}`;
      for (const field of RECT_FIELDS) setNumber(`rect-${field}`, Math.round(rect[field] * 10000) / 100);
    }

    const size = outputSize(state, this.#info);
    setNumber('width', size.width);
    setNumber('height', size.height);
    button('size-clear').disabled = state.resize === null;

    this.#overlay.show(
      this.#tool && !this.#comparing
        ? { kind: this.#tool, rects, active: this.#active, crop: state.crop, ratio: this.#ratio(), min: this.#minimum() }
        : null,
    );
  }
}
