// Large files, in Chromium only. The configuration runs this alone, after everything else.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { decodeWithBrowser, expect, exportFile, openFile, photoPath, setSlider, settled, start, test } from './helpers';
import type { Site } from './server';

test.setTimeout(180_000);

const MB = 1_000_000;

/** Lets the test see how large the WebAssembly memory has become. It never shrinks, so this is the peak. */
function exposeMemory(site: Site): void {
  const assets = new URL('../dist/assets/', import.meta.url);
  const worker = readdirSync(assets).find((name) => name.startsWith('worker-'))!;
  const probe = `{ const original = WebAssembly.instantiate;
    WebAssembly.instantiate = async (...args) => {
      const result = await original(...args);
      self.engineMemory = (result.instance ?? result).exports.memory;
      return result;
    }; }\n`;
  site.overrides.set(`/assets/${worker}`, probe + readFileSync(new URL(worker, assets), 'utf8'));
}

async function engineMemory(page: Page): Promise<number> {
  const sizes = await Promise.all(
    page.workers().map((w) => w.evaluate(() => (self as unknown as { engineMemory?: WebAssembly.Memory }).engineMemory?.buffer.byteLength ?? 0)),
  );
  return Math.max(...sizes);
}

/** Records the longest time the main thread couldn't run a timer. */
async function watchMainThread(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const watch = { longest: 0, last: performance.now(), on: true };
    Object.assign(window, { watch });
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      const now = performance.now();
      watch.longest = Math.max(watch.longest, now - watch.last);
      watch.last = now;
      if (watch.on) setTimeout(() => channel.port2.postMessage(0), 5);
    };
    channel.port2.postMessage(0);
  });
  return () =>
    page.evaluate(() => {
      const { watch } = window as unknown as { watch: { longest: number; on: boolean } };
      watch.on = false;
      return watch.longest;
    });
}

test('opens and exports 50 megapixels without blocking the page', async ({ page, site }) => {
  exposeMemory(site);
  const [width, height] = [8660, 5773];
  const photo = photoPath(width, height, 1);
  await start(page, site);
  await openFile(page, photo);
  const afterOpening = await engineMemory(page);

  // Every step that needs another full-size buffer.
  await page.click('#rotate-right');
  await page.click('#tool-redact');
  await page.click('#redact-add');
  await page.click('#tool-redact');
  await setSlider(page, 'saturation', 20);
  await setSlider(page, 'blur', 8);
  await setSlider(page, 'sharpen', 30);
  await settled(page);

  const stop = await watchMainThread(page);
  const started = Date.now();
  const jpeg = await exportFile(page, 'jpeg');
  const seconds = (Date.now() - started) / 1000;
  const png = await exportFile(page, 'png');
  const blocked = await stop();
  const peak = await engineMemory(page);
  console.log(
    `50 megapixels: WebAssembly memory ${Math.round(afterOpening / MB)} MB after opening, ${Math.round(peak / MB)} MB at most; ` +
      `JPEG export with blur and sharpen ${seconds.toFixed(1)} s; main thread blocked for at most ${blocked.toFixed(0)} ms`,
  );
  expect(blocked).toBeLessThanOrEqual(100);
  expect([png.bytes.readUInt32BE(16), png.bytes.readUInt32BE(20)]).toEqual([height, width]);
  const size = await page.evaluate(async (base64) => {
    const image = await createImageBitmap(await (async () => new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]))());
    return [image.width, image.height];
  }, jpeg.bytes.toString('base64'));
  expect(size).toEqual([height, width]);
});

test('exporting 12 megapixels does not block the page', async ({ page, site }) => {
  await start(page, site);
  await openFile(page, photoPath(4000, 3000, 1));
  await setSlider(page, 'contrast', 25);
  await settled(page);
  const stop = await watchMainThread(page);
  await exportFile(page, 'jpeg');
  const png = await exportFile(page, 'png');
  const blocked = await stop();
  console.log(`12 megapixels: main thread blocked for at most ${blocked.toFixed(0)} ms during export`);
  expect(blocked).toBeLessThanOrEqual(100);
  expect(await decodeWithBrowser(page, png.bytes.subarray(0), 'image/png')).toMatchObject({ width: 4000, height: 3000 });
});

/** Memory of all browser processes that show pages, as the operating system counts it. */
function processMemory(pids: number[]): number {
  if (process.platform === 'win32') {
    const script = `(Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Measure-Object PrivateMemorySize64 -Sum).Sum`;
    return Number(execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }));
  }
  const kilobytes = execFileSync('ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' });
  return kilobytes.trim().split(/\s+/).reduce((sum, v) => sum + Number(v) * 1024, 0);
}

test('memory does not grow over 20 different images', async ({ page, site, browser }) => {
  const photos = Array.from({ length: 20 }, (_, i) => photoPath(4000, 3000, i + 1));
  await start(page, site);
  const session = await browser.newBrowserCDPSession();
  const pageSession = await page.context().newCDPSession(page);
  const samples: number[] = [];
  for (const photo of photos) {
    await openFile(page, photo);
    expect(page.workers().length).toBe(1);
    await pageSession.send('HeapProfiler.collectGarbage');
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    samples.push(processMemory(processInfo.filter((p) => p.type === 'renderer').map((p) => p.id)) / MB);
  }
  console.log(`Page process memory after each of 20 images, MB: ${samples.map((v) => Math.round(v)).join(' ')}`);
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;
  // Keeping even the pixels of each image would add 48 MB per step, over 600 MB in all.
  expect(median(samples.slice(-5)) - median(samples.slice(2, 7))).toBeLessThan(100);
});
