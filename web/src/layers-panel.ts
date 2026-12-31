import { byId } from './dom';
import type { Layer } from './state';

export interface LayersPanelEvents {
  select(id: number): void;
  show(id: number, visible: boolean): void;
}

export const layerName = (id: number) => (id === 0 ? 'Background' : `Layer ${id}`);

interface Row {
  item: HTMLElement;
  visible: HTMLInputElement;
  select: HTMLButtonElement;
}

/** The list of layers, topmost first. */
export class LayersPanel {
  readonly #list = byId('layers');
  readonly #events: LayersPanelEvents;
  readonly #rows = new Map<number, Row>();
  #order = '';

  constructor(events: LayersPanelEvents) {
    this.#events = events;
  }

  render(layers: readonly Layer[], selected: number): void {
    for (const [id, row] of this.#rows) {
      if (layers.some((l) => l.id === id)) continue;
      row.item.remove();
      this.#rows.delete(id);
    }
    for (const { id, visible } of layers) {
      const row = this.#rows.get(id) ?? this.#makeRow(id);
      row.visible.checked = visible;
      row.select.setAttribute('aria-pressed', String(id === selected));
    }
    const order = layers.map((l) => l.id).join();
    // Moving elements would take the focus away, so only do it when the order changed.
    if (order === this.#order) return;
    this.#order = order;
    this.#list.replaceChildren(...layers.toReversed().map((l) => this.#rows.get(l.id)!.item));
  }

  focus(id: number): void {
    this.#rows.get(id)?.select.focus();
  }

  #makeRow(id: number): Row {
    const item = document.createElement('li');
    const visible = document.createElement('input');
    visible.type = 'checkbox';
    visible.setAttribute('aria-label', `Show ${layerName(id)}`);
    visible.addEventListener('change', () => this.#events.show(id, visible.checked));
    const select = document.createElement('button');
    select.type = 'button';
    select.textContent = layerName(id);
    select.addEventListener('click', () => this.#events.select(id));
    item.append(visible, select);
    const row = { item, visible, select };
    this.#rows.set(id, row);
    return row;
  }
}
