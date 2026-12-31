const LIMIT = 100;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Undo and redo. A drag calls `change` many times and `commit` once, so it is one step. */
export class History<State> {
  #past: State[] = [];
  #future: State[] = [];
  #present: State;
  /** State from before the drag in progress. */
  #before: State | null = null;

  constructor(initial: State) {
    this.#present = initial;
  }

  get state(): State {
    return this.#present;
  }
  get canUndo(): boolean {
    return this.#past.length > 0 || (this.#before !== null && !same(this.#before, this.#present));
  }
  get canRedo(): boolean {
    return this.#future.length > 0;
  }

  /** Every state that undo or redo can still reach, and the current one. */
  get all(): State[] {
    return [...this.#past, ...(this.#before ? [this.#before] : []), this.#present, ...this.#future];
  }

  change(state: State): void {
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
