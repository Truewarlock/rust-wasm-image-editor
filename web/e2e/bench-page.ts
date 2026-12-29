// Measures the real worker and WebAssembly from the main thread. Started by bench.mjs.
import { startEngine } from '../src/engine';
import { DEFAULT_STATE, type EditState } from '../src/state';

const client = await startEngine();

async function measure(runs: number, work: (run: number) => Promise<unknown>) {
  const times: number[] = [];
  for (let run = 0; run < runs; run++) {
    const start = performance.now();
    await work(run);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const round = (v: number) => Math.round(v * 10) / 10;
  return { median: round(times[runs >> 1]!), min: round(times[0]!), max: round(times.at(-1)!), runs };
}

const edit = (change: Partial<EditState>): EditState => ({ ...DEFAULT_STATE, ...change });

async function bench(): Promise<Record<string, unknown>> {
  const file = document.querySelector('input')!.files![0]!;
  const colour = (run: number) => edit({ exposure: 0.2 + run * 0.01, contrast: 20, saturation: 30 });
  const jpeg = { format: 'jpeg', quality: 90, background: 0xffffff } as const;
  const results: Record<string, unknown> = {};
  results['open and decode'] = await measure(7, async () => client.open(await file.arrayBuffer()));
  results['first preview (makes the 1600 px copy)'] = await measure(1, () => client.preview(DEFAULT_STATE, 1600));
  results['preview, colour only'] = await measure(41, (run) => client.preview(colour(run), 1600));
  results['preview, blur 40 and sharpen 50'] = await measure(9, (run) => client.preview(edit({ blur: 40 - run / 10, sharpen: 50 }), 1600));
  results['export JPEG'] = await measure(5, (run) => client.export(colour(run), jpeg));
  results['export PNG'] = await measure(3, (run) => client.export(colour(run), { format: 'png' }));
  return results;
}

Object.assign(window, { bench });
