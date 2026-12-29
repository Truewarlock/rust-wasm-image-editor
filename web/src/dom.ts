/** Finds an element that index.html must contain. */
export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} is missing`);
  return element as T;
}

export const button = (id: string) => byId<HTMLButtonElement>(id);
export const input = (id: string) => byId<HTMLInputElement>(id);

const running = new Set<{ label: string }>();

/** Shows a progress message if the work takes longer than 200 ms. */
export async function withProgress<T>(label: string, work: Promise<T>): Promise<T> {
  const task = { label };
  const update = () => {
    const newest = [...running].at(-1);
    byId('progress').hidden = !newest;
    byId('progress-text').textContent = newest?.label ?? '';
  };
  const timer = setTimeout(() => {
    running.add(task);
    update();
  }, 200);
  try {
    return await work;
  } finally {
    clearTimeout(timer);
    running.delete(task);
    update();
  }
}
