import { readdir, readFile } from 'node:fs/promises';
import type { BrowserContext, Page } from '@playwright/test';
import {
  canvasPicture, decodeWithBrowser, expect, exportFile, fixturePath, largestDifference, openFile, setSlider, start, test,
} from './helpers';
import { serveSite } from './server';

// Copied from section 3 of AGENTS.md on purpose, not read from the configuration.
const POLICY =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const IMAGES = ['plain.jpg', 'gps.jpg', 'metadata.png'];

const offlineReady = (page: Page) => page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');

/** Two pictures, then every kind of edit and layer, then both exports. */
async function fullFlow(page: Page): Promise<void> {
  await openFile(page, fixturePath('plain.jpg'));
  await openFile(page, fixturePath('gps.jpg'));
  await page.click('#rotate-right');
  await page.click('#flip-h');
  await setSlider(page, 'exposure', 0.3);
  await setSlider(page, 'blur', 5);
  await setSlider(page, 'sharpen', 20);
  await page.click('#tool-redact');
  await page.click('#redact-add');
  await page.click('#tool-crop');
  await page.selectOption('#aspect', '1:1');
  await page.click('#tool-crop');
  await page.setInputFiles('#layer-file', fixturePath('metadata.png'));
  await expect(page.locator('#layers li')).toHaveCount(2);
  await page.locator('.box').focus();
  await page.keyboard.press('ArrowRight');
  await setSlider(page, 'opacity', 70);
  await page.click('#tool-copy');
  await page.click('#copy-make');
  await page.click('#layer-duplicate');
  await page.click('#layer-delete');
  await page.click('#undo');
  await page.click('#redo');
  await expect(page.locator('#layers li')).toHaveCount(3);
  // While a tool is active, the canvas shows the picture without its crop.
  await page.click('#tool-move');
  const shown = await canvasPicture(page);
  const { bytes } = await exportFile(page, 'png');
  expect(largestDifference(await decodeWithBrowser(page, bytes, 'image/png'), shown)).toBe(0);
  const jpeg = await exportFile(page, 'jpeg');
  expectNoMetadata(bytes, jpeg.bytes);
}

/** Walks through both files and allows only what the pixels need. */
function expectNoMetadata(png: Buffer, jpeg: Buffer): void {
  const chunks: string[] = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) chunks.push(png.toString('latin1', at + 4, at + 8));
  expect([...new Set(chunks)].filter((name) => !['IHDR', 'sRGB', 'IDAT', 'IEND'].includes(name))).toEqual([]);

  const segments: number[] = [];
  for (let at = 2; jpeg[at + 1] !== 0xda; at += jpeg.readUInt16BE(at + 2) + 2) {
    expect(jpeg[at]).toBe(0xff);
    segments.push(jpeg[at + 1]!);
  }
  // JFIF header, tables and frame header. No other application segments, no comments.
  const allowed = [0xe0, 0xdb, 0xc0, 0xc4, 0xdd];
  expect(segments.filter((marker) => !allowed.includes(marker))).toEqual([]);
  for (const file of [png, jpeg]) expect(file.includes('SECRET')).toBe(false);
}

function recordRequests(context: BrowserContext): { url: string; fromServiceWorker: Promise<boolean> }[] {
  const seen: { url: string; fromServiceWorker: Promise<boolean> }[] = [];
  context.on('request', (request) => {
    // blob: and data: addresses are memory of this page, not network.
    if (/^(blob|data):/.test(request.url())) return;
    const fromServiceWorker = request.response().then((r) => r?.fromServiceWorker() ?? false, () => false);
    seen.push({ url: request.url(), fromServiceWorker });
  });
  return seen;
}

test('the full flow sends nothing over the network', async ({ page, site, context }) => {
  await start(page, site);
  await offlineReady(page);
  const before = site.requests.length;
  expect(before).toBeGreaterThan(3);
  const seen = recordRequests(context);
  await fullFlow(page);
  // Browsers delay their own service worker update checks by a second or so. Give them time to show up.
  await page.waitForTimeout(3000);
  expect(site.requests.slice(before)).toEqual([]);
  // The browser may still report the worker script, but only for this site...
  for (const { url } of seen) expect(url.startsWith(site.url)).toBe(true);
  // ...and Chromium can tell that the service worker answered it.
  if (context.browser()!.browserType().name() === 'chromium') {
    for (const { url, fromServiceWorker } of seen) expect([url, await fromServiceWorker]).toEqual([url, true]);
  }
});

test.describe('before the service worker is ready', () => {
  test.use({ serviceWorkers: 'block' });
  test('the full flow sends nothing either', async ({ page, site }) => {
    await start(page, site);
    await page.waitForLoadState('networkidle');
    const before = site.requests.length;
    await fullFlow(page);
    expect(site.requests.slice(before)).toEqual([]);
  });
});

test('every response has the required headers', async ({ site, request }) => {
  const dist = new URL('../dist/', import.meta.url);
  const files = (await readdir(dist, { recursive: true, withFileTypes: true })).filter((f) => f.isFile());
  const paths = files.map((f) => `${f.parentPath.replaceAll('\\', '/').split('/dist')[1]!.replace(/^\/?/, '/').replace(/\/?$/, '/')}${f.name}`);
  expect(paths).toContain('/sw.js');
  for (const path of ['/', '/missing', ...paths.filter((p) => p !== '/_headers')]) {
    const headers = (await request.get(site.url + path.slice(1))).headers();
    expect([path, headers['content-security-policy']]).toEqual([path, POLICY]);
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['referrer-policy']).toBe('no-referrer');
  }
});

test('other origins are blocked from the main thread and from the worker', async ({ page, site, problems }) => {
  const other = await serveSite();
  const attempt = `async (from) => {
    const results = [];
    await fetch('${other.url}' + from + '-fetch', { mode: 'no-cors' }).then(() => results.push('fetch sent'), () => results.push('fetch blocked'));
    return results;
  }`;
  const workerScript = `(${attempt})('worker').then((r) => postMessage(r));`;
  const pageScript = `
    const image = new Image();
    image.src = '${other.url}main-image';
    const script = document.createElement('script');
    script.src = '${other.url}main-script';
    document.head.append(script);
    navigator.sendBeacon?.('${other.url}main-beacon', 'x');
    const worker = new Worker(new URL('worker.js', document.currentScript.src));
    const fromWorker = new Promise((resolve) => (worker.onmessage = (e) => resolve(e.data)));
    window.outcome = Promise.all([(${attempt})('main'), fromWorker]).then((r) => r.flat());`;
  for (const folder of ['blocked', 'control']) {
    site.overrides.set(`/${folder}/page.html`, `<!doctype html><title>t</title><script src="/${folder}/page.js"></script>`);
    site.overrides.set(`/${folder}/page.js`, pageScript);
    site.overrides.set(`/${folder}/worker.js`, workerScript);
  }
  const outcome = async (folder: string) => {
    await page.goto(`${site.url}${folder}/page.html`);
    const result = await page.evaluate(() => (window as unknown as { outcome: Promise<string[]> }).outcome);
    await page.waitForLoadState('networkidle');
    return result;
  };

  expect(await outcome('blocked')).toEqual(['fetch blocked', 'fetch blocked']);
  expect(other.requests).toEqual([]);

  // The same page without the headers does get through, so the check above means something.
  for (const file of ['page.html', 'page.js', 'worker.js']) site.unprotected.add(`/control/${file}`);
  expect(await outcome('control')).toEqual(['fetch sent', 'fetch sent']);
  expect(other.requests).toEqual(expect.arrayContaining(['/main-fetch', '/worker-fetch', '/main-image']));
  await other.close();
  // The blocked attempts are reported in the console, as they should be.
  problems.length = 0;
});

test('storage holds nothing about the images', async ({ page, site, context }) => {
  await start(page, site);
  await offlineReady(page);
  await fullFlow(page);
  const stored = await page.evaluate(async () => {
    const cached: { path: string; type: string | null; text: string }[] = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) {
        const response = (await cache.match(request))!;
        cached.push({
          path: new URL(request.url).pathname,
          type: response.headers.get('content-type'),
          text: new TextDecoder('latin1').decode(await response.arrayBuffer()),
        });
      }
    }
    const files: string[] = [];
    try {
      const directory = await navigator.storage.getDirectory();
      for await (const name of (directory as unknown as { keys(): AsyncIterable<string> }).keys()) files.push(name);
    } catch {
      // Not every browser has a private file system in tests.
    }
    return {
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
      databases: (await indexedDB.databases()).map((d) => d.name),
      address: location.href,
      files,
      cached,
    };
  });
  expect(stored).toMatchObject({ local: [], session: [], databases: [], files: [], address: site.url });
  expect(await context.cookies()).toEqual([]);
  expect(stored.cached.length).toBeGreaterThan(5);
  const sources = await Promise.all(IMAGES.map((name) => readFile(fixturePath(name), 'latin1')));
  for (const { path, type, text } of stored.cached) {
    expect(path).toMatch(/^\/(|icon\.svg|app\.webmanifest|assets\/[\w.-]+\.(js|css|wasm))$/);
    expect(type).not.toMatch(/jpeg|png|webp|octet/);
    for (const name of IMAGES) expect(text.includes(name)).toBe(false);
    for (const source of sources) expect(text.includes(source.slice(200, 264))).toBe(false);
  }
});

test('works with the network off, after a reload', async ({ page, site, context, problems }) => {
  await start(page, site);
  await offlineReady(page);
  // Off twice over: the browser is offline and the server is gone.
  await context.setOffline(true);
  await site.close();
  await page.reload();
  await expect(page.locator('#open')).toBeEnabled();
  await fullFlow(page);
  // The page may have asked for an update while loading; the browser logs that this failed.
  expect(problems.filter((text) => !text.startsWith('Failed to load resource'))).toEqual([]);
  problems.length = 0;
});

test('an update waits for the next visit', async ({ page, site, context }) => {
  await start(page, site);
  await offlineReady(page);
  const dist = new URL('../dist/', import.meta.url);
  const index = await readFile(new URL('index.html', dist), 'utf8');
  const worker = await readFile(new URL('sw.js', dist), 'utf8');
  site.overrides.set('/index.html', index.replace('<title>Image editor', '<title>New version'));
  site.overrides.set('/sw.js', worker.replace(/'app-\w+'/, "'app-next'"));

  // This visit finds the update, but still uses the old version.
  await page.reload();
  await expect(page.locator('#open')).toBeEnabled();
const waiting = () => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state);
  await expect.poll(waiting).toBe('installed');
  await openFile(page, fixturePath('plain.jpg'));
  expect(await page.title()).toBe('Image editor');
  expect(await page.evaluate(() => caches.keys())).toHaveLength(2);

  await page.close();
  await expect(async () => {
    const next = await context.newPage();
    await next.goto(site.url);
    const title = await next.title();
    await next.close();
    expect(title).toBe('New version');
  }).toPass();
});
