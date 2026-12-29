import { DEFAULT_STATE, type EditState } from './state';

const LIMIT = 100;

const same = (a: EditState, b: EditState) => JSON.stringify(a) === JSON.stringify(b);

/** Undo and redo. A drag calls `change` many times and `commit` once, so it is one step. */
export class History {
  #past: EditState[] = [];
  #future: EditState[] = [];
  #present: EditState = DEFAULT_STATE;
  /** State from before the drag in progress. */
  #before: EditState | null = null;

  get state(): EditState {
    return this.#present;
  }
  get canUndo(): boolean {
    return this.#past.length > 0 || (this.#before !== null && !same(this.#before, this.#present));
  }
  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  change(state: EditState): void {
    this.#before ??= this.#present;
    this.#present = state;
  }

  commit(): void {
    const before = this.#before;
    this.#before = null;
    if (!before || same(before, this.#present)) return;
    this.#past = [...this.#past, before].slice(-LIMIT);
    this.#future = [];
  }

  /** Drops the drag in progress. */
  cancel(): void {
    if (this.#before) this.#present = this.#before;
    this.#before = null;
  }

  undo(): void {
    this.commit();
    const state = this.#past.pop();
    if (!state) return;
    this.#future.push(this.#present);
    this.#present = state;
  }

  redo(): void {
    this.commit();
    const state = this.#future.pop();
    if (!state) return;
    this.#past.push(this.#present);
    this.#present = state;
  }
}
