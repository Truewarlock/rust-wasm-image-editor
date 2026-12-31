// Measures the real worker and WebAssembly from the main thread. Started by bench.mjs.
import { startEngine } from '../src/engine';
import { singleImage } from '../src/geometry';
import { DEFAULT_STATE, type DocumentState, type EditState } from '../src/state';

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

const PHOTO = { width: 4000, height: 3000 };
const edit = (change: Partial<EditState>, source = 0) => singleImage(PHOTO, { ...DEFAULT_STATE, ...change }, source);

/** Five layers with different edits, the top one `step` pixels further right each time. */
function stacked(step: number): DocumentState {
  const base = edit({});
  const layers = [0, 1, 2, 3, 4].map((i) => ({
    ...base.layers[0]!,
    id: i,
    source: i % 2,
    opacity: i === 3 ? 60 : 100,
    frame: i === 0 ? base.layers[0]!.frame : { x: 0.1 * i + (i === 4 ? step * 0.001 : 0), y: 0.05 * i, w: 0.6, h: 0.6 },
    edit: { ...base.layers[0]!.edit, exposure: i * 0.2, blur: i * 3, sharpen: i * 10 },
  }));
  return { ...base, layers };
}

async function bench(): Promise<Record<string, unknown>> {
  const file = document.querySelector('input')!.files![0]!;
  const colour = (run: number) => edit({ exposure: 0.2 + run * 0.01, contrast: 20, saturation: 30 });
  const jpeg = { format: 'jpeg', quality: 90, background: 0xffffff } as const;
  const results: Record<string, unknown> = {};
  results['open and decode'] = await measure(7, async () => client.open(await file.arrayBuffer()));
  results['first preview (makes the 1600 px copy)'] = await measure(1, () => client.preview(edit({}), 1600));
  results['preview, colour only'] = await measure(41, (run) => client.preview(colour(run), 1600));
  results['preview, blur 40 and sharpen 50'] = await measure(9, (run) => client.preview(edit({ blur: 40 - run / 10, sharpen: 50 }), 1600));
  results['export JPEG'] = await measure(5, (run) => client.export(colour(run), jpeg));
  results['export PNG'] = await measure(3, (run) => client.export(colour(run), { format: 'png' }));
  await client.add(await file.arrayBuffer(), 1);
  results['first preview of five layers'] = await measure(1, () => client.preview(stacked(0), 1600));
  results['preview, moving one of five layers'] = await measure(41, (run) => client.preview(stacked(run), 1600));
  results['export JPEG, five layers'] = await measure(3, (run) => client.export(stacked(run), jpeg));
  return results;
}

Object.assign(window, { bench });
