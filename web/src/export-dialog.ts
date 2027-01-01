import { button, byId, input, withProgress } from './dom';
import { EngineFailure, type EngineClient } from './engine-client';
import type { Size } from './geometry';
import type { ExportOptions } from './protocol';
import type { DocumentState } from './state';

const DEBOUNCE_MS = 150;

export interface ExportJob {
  state: DocumentState;
  size: Size;
  preferPng: boolean;
}

/** Shows the real size of the file, then downloads exactly those bytes. */
export class ExportDialog {
  readonly #client: EngineClient;
  readonly #onExported: (state: DocumentState) => void;
  readonly #dialog = byId<HTMLDialogElement>('export-dialog');
  #job: ExportJob | null = null;
  #result: Blob | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Counts option changes, so only the newest result is used. */
  #wanted = 0;
  #encoding = false;

  constructor(client: EngineClient, onExported: (state: DocumentState) => void) {
    this.#client = client;
    this.#onExported = onExported;
    for (const id of ['format-jpeg', 'format-png', 'quality', 'background']) {
      input(id).addEventListener('input', () => this.#optionsChanged());
    }
    button('export-cancel').addEventListener('click', () => this.close());
    button('download').addEventListener('click', () => this.#download());
    this.#dialog.addEventListener('close', () => {
      clearTimeout(this.#timer);
      this.#wanted++;
      this.#job = null;
      this.#result = null;
    });
  }

  get isOpen(): boolean {
    return this.#dialog.open;
  }

  open(job: ExportJob): void {
    this.#job = job;
    input(job.preferPng ? 'format-png' : 'format-jpeg').checked = true;
    byId('export-dimensions').textContent = `${job.size.width} × ${job.size.height} px`;
    this.#dialog.showModal();
    this.#optionsChanged(0);
  }

  close(): void {
    if (this.#dialog.open) this.#dialog.close();
  }

  #options(): ExportOptions {
    if (input('format-png').checked) return { format: 'png' };
    return {
      format: 'jpeg',
      quality: input('quality').valueAsNumber,
      background: Number.parseInt(input('background').value.slice(1), 16),
    };
  }

  #optionsChanged(delay = DEBOUNCE_MS): void {
    byId('jpeg-options').hidden = input('format-png').checked;
    byId('quality-value').textContent = input('quality').value;
    byId('export-size').textContent = 'Working…';
    button('download').disabled = true;
    this.#result = null;
    this.#wanted++;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#encode(), delay);
  }

  /** One encode at a time. If options changed meanwhile, it starts again with the newest ones. */
  async #encode(): Promise<void> {
    if (this.#encoding || !this.#job) return;
    const version = this.#wanted;
    const options = this.#options();
    this.#encoding = true;
    let message = '';
    try {
      const bytes = await withProgress('Preparing the file…', this.#client.export(this.#job.state, options));
      if (version === this.#wanted) this.#result = new Blob([bytes], { type: `image/${options.format}` });
    } catch (error) {
      message = error instanceof EngineFailure ? error.message : 'The file could not be made';
    } finally {
      this.#encoding = false;
    }
    if (version !== this.#wanted) {
      void this.#encode();
      return;
    }
    byId('export-size').textContent = this.#result ? formatBytes(this.#result.size) : message;
    button('download').disabled = !this.#result;
  }

  #download(): void {
    if (!this.#result || !this.#job) return;
    const url = URL.createObjectURL(this.#result);
    const link = document.createElement('a');
    link.href = url;
    // A fixed name, so the original one isn't leaked.
    link.download = this.#result.type === 'image/png' ? 'edited.png' : 'edited.jpg';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    this.#onExported(this.#job.state);
    this.close();
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}
