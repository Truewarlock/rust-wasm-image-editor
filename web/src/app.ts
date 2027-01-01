import {
  centredFrame, copyArea, croppedCanvas, documentSize, flipDocument, initialDocument, insertAbove, layerAt, MAX_LAYERS, relativeTo,
  removeLayer, reorder, rotateDocument, unscaledFrame, wholeFrame, withEdit, withLayer, withRedactions,
} from './document';
import { button, byId, input, withProgress } from './dom';
import { EngineFailure, type EngineClient } from './engine-client';
import { ExportDialog } from './export-dialog';
import { flip, FREE_MAX, FULL, MAX_PIXELS, moveFree, proportional, proportionalWithin, turnedSize, withRatio, type Size } from './geometry';
import { History } from './history';
import { layerName, LayersPanel } from './layers-panel';
import { Overlay } from './overlay';
import type { ImageInfo } from './protocol';
import { DEFAULT_STATE, type DocumentState, type Layer, type Rect } from './state';

const TOO_LARGE = 'This file is larger than 100 MB.';
const PREVIEW_EDGE = 1600;
const MAX_FILE_BYTES = 100_000_000;
const MAX_REDACTIONS = 100;
const SLIDERS = ['exposure', 'contrast', 'saturation', 'blur', 'sharpen'] as const;
const RECT_FIELDS = ['x', 'y', 'w', 'h'] as const;
const TOOLS = ['move', 'copy', 'crop', 'redact'] as const;
const RATIOS: Record<string, number> = { '1:1': 1, '4:3': 4 / 3, '16:9': 16 / 9 };
const WARNINGS: Record<string, string> = {
  color_profile_ignored: "This image's colour profile could not be read, so colours may look slightly different.",
};

type Tool = (typeof TOOLS)[number];

interface Source {
  file: File;
  info: ImageInfo;
}

export class App {
  readonly #client: EngineClient;
  readonly #canvas = byId<HTMLCanvasElement>('canvas');
  readonly #overlay: Overlay;
  readonly #dialog: ExportDialog;
  readonly #panel: LayersPanel;
  #history = new History<DocumentState>(initialDocument({ width: 1, height: 1 }));
  /** Every image in use. Number 0 is the one the picture was opened from. */
  #sources = new Map<number, Source>();
  /** The unedited picture. */
  #initial = this.#history.state;
  #selected = 0;
  #nextLayer = 1;
  #nextSource = 1;
  /** False after a crash, until the file is opened again. */
  #loaded = false;
  #opening = false;
  #tool: Tool | null = null;
  /** What the copy tool will copy, in fractions of the layer's image. */
  #area = FULL;
  #active = 0;
  #comparing = false;
  #exported = this.#initial;
  #previews = 0;

  constructor(client: EngineClient) {
    this.#client = client;
    client.onCrash = () => this.#crashed();
    this.#dialog = new ExportDialog(client, (state) => (this.#exported = state));
    this.#overlay = new Overlay(byId('overlay'), {
      change: (index, rect) => this.#changeRect(index, rect),
      commit: () => this.#commit(),
      cancel: () => {
        this.#history.cancel();
        this.#active = Math.max(0, this.#layer.edit.redactions.length - 1);
        this.#render();
      },
      select: (index) => {
        if (this.#active === index) return;
        this.#active = index;
        this.#renderControls();
      },
      create: (rect) => {
        const { redactions } = this.#layer.edit;
        if (redactions.length >= MAX_REDACTIONS) return null;
        this.#active = redactions.length;
        this.#change(withRedactions(this.#history.state, this.#selected, [...redactions, rect]));
        return this.#active;
      },
      remove: (index) => (this.#tool === 'move' ? this.#deleteLayer() : this.#removeRedaction(index)),
      click: (x, y) => {
        const layer = layerAt(this.#history.state, x, y);
        if (layer) this.#select(layer.id);
      },
    });
    this.#panel = new LayersPanel({
      select: (id) => this.#select(id),
      show: (id, visible) => this.#edit(withLayer(this.#history.state, id, { visible })),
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
    const layerPicker = input('layer-file');
    button('layer-add').addEventListener('click', () => layerPicker.click());
    layerPicker.addEventListener('change', () => {
      const file = layerPicker.files?.[0];
      layerPicker.value = '';
      if (file) void this.#addImage(file);
    });
    button('dismiss').addEventListener('click', () => (byId('notice').hidden = true));
    button('reopen').addEventListener('click', () => void this.#reopen());
  }

  async #open(file: File): Promise<void> {
    if (this.#opening || this.#dialog.isOpen) return;
    if (this.#hasUnexportedEdits() && !window.confirm('Open another image? Your edits to this one have not been exported.')) return;
    byId('notice').hidden = true;
    const result = await this.#load(new Map([[0, file]]));
    if (typeof result === 'string') {
      // If opening replaced the worker, bring the previous picture back, edits included.
      if (this.#sources.size > 0 && !this.#loaded) await this.#load(this.#files());
      this.#notify(result, this.#sources.size > 0 && !this.#loaded);
      this.#render();
      return;
    }
    this.#sources = result;
    const { info } = result.get(0)!;
    this.#initial = initialDocument(info);
    this.#history = new History(this.#initial);
    this.#exported = this.#initial;
    this.#tool = null;
    this.#active = 0;
    this.#selected = 0;
    this.#nextLayer = 1;
    this.#nextSource = 1;
    input('keep-shape').checked = true;
    input('layer-keep-shape').checked = true;
    byId<HTMLSelectElement>('aspect').value = 'free';
    byId('file-name').textContent = file.name;
    for (const id of ['stage', 'panel', 'actions']) byId(id).hidden = false;
    byId('welcome').hidden = true;
    this.#say(`Image opened, ${info.width} by ${info.height} pixels`);
    this.#warn(info);
    this.#render();
  }

  #say(message: string): void {
    byId('status').textContent = message;
  }

  #warn({ warnings }: ImageInfo): void {
    if (warnings.length > 0) this.#notify(warnings.map((code) => WARNINGS[code] ?? code).join(' '));
  }

  #files(): Map<number, File> {
    return new Map([...this.#sources].map(([id, { file }]) => [id, file]));
  }

  /** Opens images in a fresh worker, number 0 first. Returns a message if that failed. */
  async #load(files: Map<number, File>): Promise<Map<number, Source> | string> {
    if ([...files.values()].some((file) => file.size > MAX_FILE_BYTES)) return TOO_LARGE;
    this.#opening = true;
    this.#loaded = false;
    // An export now would apply the old edits to the new image.
    this.#renderControls();
    const work = async () => {
      const result = new Map<number, Source>();
      for (const [id, file] of files) {
        const bytes = await file.arrayBuffer();
        const info = await (result.size === 0 ? this.#client.open(bytes, id) : this.#client.add(bytes, id));
        result.set(id, { file, info });
      }
      return result;
    };
    try {
      const result = await withProgress('Opening…', work());
      this.#loaded = true;
      return result;
    } catch (error) {
      return openingError(error);
    } finally {
      this.#opening = false;
    }
  }

  async #reopen(): Promise<void> {
    if (this.#sources.size === 0 || this.#opening) return;
    byId('notice').hidden = true;
    const result = await this.#load(this.#files());
    if (typeof result === 'string') this.#notify(result, true);
    this.#render();
  }

  /** Adds an image to the picture as a new layer. */
  async #addImage(file: File): Promise<void> {
    if (this.#opening || !this.#loaded || this.#history.state.layers.length >= MAX_LAYERS) return;
    byId('notice').hidden = true;
    if (file.size > MAX_FILE_BYTES) {
      this.#notify(TOO_LARGE);
      return;
    }
    const source = this.#nextSource++;
    this.#opening = true;
    this.#renderControls();
    try {
      const work = file.arrayBuffer().then((bytes) => {
        // After a crash the new worker holds none of the other images.
        if (!this.#loaded) throw new EngineFailure('crashed', 'The image engine stopped unexpectedly');
        return this.#client.add(bytes, source);
      });
      const info = await withProgress('Adding the image…', work);
      this.#sources.set(source, { file, info });
      // Duplicating or redoing may have used the last place meanwhile.
      if (this.#history.state.layers.length >= MAX_LAYERS) {
        this.#notify(`A picture can have at most ${MAX_LAYERS} layers.`);
        return;
      }
      const frame = centredFrame(this.#history.state, info);
      this.#addLayer({ id: this.#nextLayer++, source, visible: true, opacity: 100, frame, edit: DEFAULT_STATE });
      this.#warn(info);
    } catch (error) {
      const crashed = error instanceof EngineFailure && error.code === 'crashed';
      // The other images went with the worker, but they can be opened again.
      if (crashed) this.#loaded = false;
      this.#notify(openingError(error), crashed);
    } finally {
      this.#opening = false;
      this.#freeSources();
      this.#renderControls();
    }
  }

  #crashed(): void {
    this.#loaded = false;
    this.#dialog.close();
    // While opening or adding an image, that reports the failure instead.
    if (this.#opening) return;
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
    return state !== JSON.stringify(this.#exported) && state !== JSON.stringify(this.#initial);
  }

  // ---- editing ----

  get #layer(): Layer {
    const { layers } = this.#history.state;
    return layers.find((l) => l.id === this.#selected) ?? layers.at(-1)!;
  }

  #image(layer: Layer): Size {
    return this.#sources.get(layer.source)!.info;
  }

  #select(id: number): void {
    if (this.#selected === id) return;
    this.#history.commit();
    this.#selected = id;
    this.#active = 0;
    this.#area = FULL;
    this.#renderControls();
  }

  #addLayer(layer: Layer): void {
    this.#edit(insertAbove(this.#history.state, this.#selected, layer));
    this.#select(layer.id);
    this.#tool = 'move';
    this.#render();
    this.#say(`${layerName(layer.id)} added`);
  }

  #deleteLayer(): void {
    const { layers } = this.#history.state;
    if (layers.length < 2) return;
    const index = layers.findIndex((l) => l.id === this.#selected);
    const next = layers[index === 0 ? 1 : index - 1]!;
    this.#say(`${layerName(this.#selected)} deleted`);
    this.#edit(removeLayer(this.#history.state, this.#selected));
    this.#select(next.id);
    this.#panel.focus(next.id);
  }

  /** Frees images that no undo or redo step can bring back. */
  #freeSources(): void {
    if (this.#opening || !this.#loaded || this.#sources.size < 2) return;
    // The first image stays: it is what "Hold to compare" shows.
    const used = new Set([0, ...this.#history.all.flatMap((state) => state.layers.map((l) => l.source))]);
    if ([...this.#sources.keys()].every((id) => used.has(id))) return;
    for (const id of this.#sources.keys()) if (!used.has(id)) this.#sources.delete(id);
    // If this fails the worker has crashed, which is reported elsewhere.
    this.#client.retain([...used]).catch(() => {});
  }

  #change(state: DocumentState): void {
    this.#history.change(state);
    this.#render();
  }

  #commit(): void {
    this.#history.commit();
    this.#freeSources();
    this.#renderControls();
  }

  #edit(state: DocumentState): void {
    this.#history.commit();
    this.#history.change(state);
    this.#history.commit();
    this.#freeSources();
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
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || this.#sources.size === 0 || this.#dialog.isOpen) return;
      // Number fields undo their own typing.
      if (event.target instanceof HTMLInputElement && event.target.type === 'number') return;
      event.preventDefault();
      this.#step(event.shiftKey ? 'redo' : 'undo');
    });

    for (const direction of ['left', 'right'] as const) {
      onClick(`rotate-${direction}`, () => {
        aspect.value = 'free';
        this.#edit(rotateDocument(state(), direction));
      });
    }
    onClick('flip-h', () => this.#edit(flipDocument(state(), 'h')));
    onClick('flip-v', () => this.#edit(flipDocument(state(), 'v')));
    onClick('reset', () => this.#edit(this.#initial));

    for (const name of SLIDERS) {
      input(name).addEventListener('input', () => this.#change(withEdit(state(), this.#layer.id, { [name]: input(name).valueAsNumber })));
      input(name).addEventListener('change', () => this.#commit());
    }

    this.#bindLayers();
    for (const tool of TOOLS) onClick(`tool-${tool}`, () => this.#setTool(tool));
    aspect.addEventListener('change', () => {
      const ratio = this.#ratio();
      if (ratio !== null) this.#edit(this.#withCrop(withRatio(state().crop ?? FULL, ratio)));
      this.#render();
    });
    onClick('crop-clear', () => {
      aspect.value = 'free';
      this.#edit(this.#withCrop(FULL));
    });
    onClick('redact-add', () => {
      const { redactions } = this.#layer.edit;
      this.#active = redactions.length;
      this.#edit(withRedactions(state(), this.#layer.id, [...redactions, this.#newBox()]));
      this.#overlay.focus(this.#active);
    });
    onClick('redact-delete', () => this.#removeRedaction(this.#active));
    for (const field of RECT_FIELDS) {
      const box = input(`rect-${field}`);
      box.addEventListener('change', () => {
        const rect = this.#rects()[this.#active];
        const value = box.valueAsNumber / 100;
        if (rect && Number.isFinite(value)) {
          this.#changeRect(this.#active, this.#typedRect(rect, field, value));
          this.#commit();
        }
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
      const size = documentSize(state());
      this.#dialog.open({ state: state(), size, preferPng: this.#sources.get(0)!.info.format === 'png' });
    });
  }

  #bindLayers(): void {
    const onClick = (id: string, action: () => void) => button(id).addEventListener('click', action);
    const state = () => this.#history.state;
    onClick('layer-duplicate', () => this.#addLayer({ ...this.#layer, id: this.#nextLayer++ }));
    onClick('layer-up', () => this.#edit(reorder(state(), this.#layer.id, 1)));
    onClick('layer-down', () => this.#edit(reorder(state(), this.#layer.id, -1)));
    onClick('layer-delete', () => this.#deleteLayer());
    input('opacity').addEventListener('input', () => {
      this.#change(withLayer(state(), this.#layer.id, { opacity: input('opacity').valueAsNumber }));
    });
    input('opacity').addEventListener('change', () => this.#commit());
    for (const axis of ['h', 'v'] as const) {
      onClick(`layer-flip-${axis}`, () => this.#edit(withLayer(state(), this.#layer.id, { edit: flip(this.#layer.edit, axis) })));
    }
    onClick('layer-unscaled', () => {
      const frame = unscaledFrame(state(), this.#layer, this.#image(this.#layer));
      this.#edit(withLayer(state(), this.#layer.id, { frame }));
    });
    input('layer-keep-shape').addEventListener('change', () => this.#renderControls());
    onClick('copy-make', () => {
      const copy = copyArea(this.#layer, this.#area, this.#image(this.#layer), this.#nextLayer);
      if (!copy) {
        this.#notify('That area is outside the layer.');
        return;
      }
      this.#nextLayer++;
      this.#addLayer(copy);
      this.#overlay.focus(0);
    });
  }

  /** A box in the middle of the part the layer shows. */
  #newBox(): Rect {
    const part = this.#layer.edit.crop ?? FULL;
    return { x: part.x + 0.35 * part.w, y: part.y + 0.4 * part.h, w: 0.3 * part.w, h: 0.2 * part.h };
  }

  #setTool(tool: Tool): void {
    this.#history.commit();
    this.#tool = this.#tool === tool ? null : tool;
    this.#active = 0;
    this.#resetArea();
    this.#render();
  }

  #resetArea(): void {
    const part = this.#layer.edit.crop ?? FULL;
    this.#area = { x: part.x + part.w / 4, y: part.y + part.h / 4, w: part.w / 2, h: part.h / 2 };
  }

  #rects(): readonly Rect[] {
    switch (this.#tool) {
      case 'crop': return [this.#history.state.crop ?? FULL];
      case 'redact': return this.#layer.edit.redactions;
      case 'move': return [this.#layer.frame];
      case 'copy': return [this.#area];
      default: return [];
    }
  }

  #changeRect(index: number, rect: Rect): void {
    const { id, edit } = this.#layer;
    const state = this.#history.state;
    if (this.#tool === 'copy') {
      // Not an edit yet.
      this.#area = rect;
      this.#renderControls();
    } else if (this.#tool === 'move') {
      this.#change(withLayer(state, id, { frame: rect }));
    } else if (this.#tool === 'redact') {
      this.#change(withRedactions(state, id, edit.redactions.map((r, i) => (i === index ? rect : r))));
    } else {
      this.#change(this.#withCrop(rect));
    }
  }

  #withCrop(rect: Rect): DocumentState {
    const state = this.#history.state;
    const isFull = rect.w >= 1 && rect.h >= 1;
    const next = { ...state, crop: isFull ? null : rect };
    if (!next.resize || !input('keep-shape').checked) return next;
    // Keep the chosen width, and let the height follow the new shape.
    return { ...next, resize: proportionalWithin(croppedCanvas(next), next.resize.width) };
  }

  #removeRedaction(index: number): void {
    const { redactions } = this.#layer.edit;
    if (index >= redactions.length) return;
    this.#active = Math.max(0, Math.min(index, redactions.length - 2));
    this.#edit(withRedactions(this.#history.state, this.#layer.id, redactions.filter((_, i) => i !== index)));
    if (redactions.length > 1) this.#overlay.focus(this.#active);
    else button('redact-add').focus();
  }

  /** The shape that resizing keeps, in fractions of what the overlay covers, or null for free. */
  #ratio(): number | null {
    if (this.#tool === 'move') return input('layer-keep-shape').checked ? this.#layer.frame.w / this.#layer.frame.h : null;
    const ratio = RATIOS[byId<HTMLSelectElement>('aspect').value];
    if (ratio === undefined || this.#tool !== 'crop') return null;
    const { width, height } = this.#history.state.canvas;
    return (ratio * height) / width;
  }

  #minimum(): number {
    const ofLayer = this.#tool === 'redact' || this.#tool === 'copy';
    const { width, height } = ofLayer ? turnedSize(this.#layer.edit, this.#image(this.#layer)) : this.#history.state.canvas;
    return Math.min(1, Math.max(0.01, 1 / width, 1 / height));
  }

  #typedRect(rect: Rect, field: (typeof RECT_FIELDS)[number], value: number): Rect {
    const min = this.#minimum();
    const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high);
    if (this.#tool === 'move') {
      if (field === 'x') return moveFree(rect, value - rect.x, 0, min);
      if (field === 'y') return moveFree(rect, 0, value - rect.y, min);
      const ratio = this.#ratio();
      if (ratio === null) return { ...rect, [field]: clamp(value, min, Math.max(FREE_MAX, rect[field])) };
      const max = Math.max(FREE_MAX, rect.w, rect.h);
      const length = Math.max(value, min);
      const w = Math.min(field === 'w' ? length : length * ratio, max, max * ratio);
      return { ...rect, w, h: w / ratio };
    }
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
      const natural = croppedCanvas(state);
      const size = input('keep-shape').checked
        ? proportional(natural, { [side]: value })
        : { ...documentSize(state), [side]: value };
      if (size.width * size.height > MAX_PIXELS) {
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
  #visibleState(): DocumentState {
    if (this.#comparing) return this.#initial;
    const state = this.#history.state;
    if (!this.#tool) return state;
    // Blur is measured in output pixels, so allow for the missing resize.
    const scale = state.resize ? croppedCanvas(state).width / state.resize.width : 1;
    const layers = state.layers.map((l) => ({ ...l, edit: { ...l.edit, blur: Math.min(50, l.edit.blur * scale) } }));
    return { ...state, layers, crop: null, resize: null };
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
      const frame = await withProgress('Updating the preview…', this.#client.preview(this.#visibleState(), PREVIEW_EDGE));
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
    if (this.#sources.size === 0) return;
    const stage = byId('stage');
    const style = getComputedStyle(stage);
    const room = {
      width: stage.clientWidth - 2 * Number.parseFloat(style.paddingLeft),
      height: stage.clientHeight - 2 * Number.parseFloat(style.paddingTop),
    };
    const size = documentSize(this.#visibleState());
    const scale = Math.min(room.width / size.width, room.height / size.height);
    if (!(scale > 0)) return;
    const frame = byId('frame');
    frame.style.width = `${size.width * scale}px`;
    frame.style.height = `${size.height * scale}px`;
  }

  #renderControls(overwriteFocused = false): void {
    if (this.#sources.size === 0) return;
    const state = this.#history.state;
    // Undo may have removed the selected layer.
    if (this.#selected !== this.#layer.id) {
      this.#selected = this.#layer.id;
      this.#resetArea();
    }
    const { edit, opacity } = this.#layer;
    // Don't change a number field while the user is typing in it.
    const setNumber = (id: string, value: number) => {
      if (overwriteFocused || document.activeElement !== input(id)) input(id).value = String(value);
    };
    button('undo').disabled = !this.#history.canUndo;
    button('redo').disabled = !this.#history.canRedo;
    button('export').disabled = !this.#loaded;
    button('compare').disabled = !this.#loaded;

    for (const name of SLIDERS) {
      input(name).value = String(edit[name]);
      byId(`${name}-value`).textContent = name === 'exposure' ? edit[name].toFixed(2) : String(edit[name]);
    }
    this.#renderLayers(opacity);

    const rects = this.#rects();
    this.#active = Math.min(this.#active, Math.max(0, rects.length - 1));
    const rect = rects[this.#active];
    for (const tool of TOOLS) {
      button(`tool-${tool}`).setAttribute('aria-pressed', String(this.#tool === tool));
      byId(`${tool}-options`).hidden = this.#tool !== tool;
    }
    button('crop-clear').disabled = state.crop === null;
    button('redact-add').disabled = edit.redactions.length >= MAX_REDACTIONS;
    button('redact-delete').disabled = edit.redactions.length === 0;
    byId('rect-fields').hidden = !rect;
    if (rect) {
      byId('rect-title').textContent = this.#tool === 'redact' ? `Box ${this.#active + 1} of ${rects.length}` : this.#rectName();
      for (const field of RECT_FIELDS) setNumber(`rect-${field}`, Math.round(rect[field] * 10000) / 100);
    }

    const size = documentSize(state);
    setNumber('width', size.width);
    setNumber('height', size.height);
    button('size-clear').disabled = state.resize === null;

    if (!this.#tool || this.#comparing) {
      this.#overlay.show(null);
      return;
    }
    const area = this.#tool === 'redact' || this.#tool === 'copy' ? wholeFrame(this.#layer) : FULL;
    this.#overlay.show({
      kind: this.#tool,
      area,
      name: this.#rectName(),
      rects,
      active: this.#active,
      crop: this.#tool === 'copy' ? this.#area : state.crop && relativeTo(state.crop, area),
      ratio: this.#ratio(),
      min: this.#minimum(),
    });
  }

  #rectName(): string {
    if (this.#tool === 'move') return layerName(this.#layer.id);
    return this.#tool === 'copy' ? 'Area to copy' : 'Crop area';
  }

  #renderLayers(opacity: number): void {
    const { layers } = this.#history.state;
    const { id, edit } = this.#layer;
    const index = layers.indexOf(this.#layer);
    const full = layers.length >= MAX_LAYERS;
    this.#panel.render(layers, id);
    button('layer-add').disabled = full || !this.#loaded || this.#opening;
    button('layer-duplicate').disabled = full;
    button('copy-make').disabled = full;
    button('layer-up').disabled = index === layers.length - 1;
    button('layer-down').disabled = index === 0;
    button('layer-delete').disabled = layers.length === 1;
    const covered = edit.redactions.length > 0;
    input('opacity').value = String(opacity);
    input('opacity').disabled = covered;
    byId('opacity-value').textContent = `${opacity}%`;
    byId('opacity-note').hidden = !covered;
    // With a single layer there is nothing to tell apart.
    byId('adjust-name').textContent = layers.length > 1 ? layerName(id) : '';
  }
}

function openingError(error: unknown): string {
  if (error instanceof EngineFailure && error.code !== 'crashed') return error.message;
  return 'This image could not be opened.';
}
