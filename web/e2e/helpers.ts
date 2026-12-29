import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';
import { serveSite, type Site } from './server';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** `site` is a private server; `problems` collects errors and policy violations and must stay empty. */
export const test = base.extend<{ site: Site; problems: string[] }>({
  site: async ({}, use) => {
    const site = await serveSite();
    await use(site);
    await site.close();
  },
  problems: [
    async ({ page }, use) => {
      const problems: string[] = [];
      page.on('pageerror', (error) => {
        if (!`${error}${error.stack}`.includes('chrome://juggler/')) problems.push(String(error));
      });
      page.on('console', (message) => {
        // Playwright's own Firefox driver, when a navigation interrupts a starting worker.
        if (message.text().includes('chrome://juggler/')) return;
        if (message.type() === 'error' || /content security policy/i.test(message.text())) problems.push(message.text());
      });
      await use(problems);
      expect(problems).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export const fixturePath = (name: string) => `${root}fixtures/files/${name}`;

/** Makes a large photo once. Kept outside the repository's history. */
export function photoPath(width: number, height: number, seed: number): string {
  const folder = `${root}web/e2e/.photos`;
  const path = `${folder}/${width}x${height}-${seed}.jpg`;
  if (!existsSync(path)) {
    mkdirSync(folder, { recursive: true });
    const temporary = `${path}.${process.pid}`;
    execFileSync('cargo', ['run', '--release', '-q', '--example', 'make_photo', '--', temporary, `${width}`, `${height}`, `${seed}`], { cwd: root });
    renameSync(temporary, path);
  }
  return path;
}

export async function start(page: Page, site: Site): Promise<void> {
  await page.goto(site.url);
  await expect(page.locator('#open')).toBeEnabled();
}

export async function openFile(page: Page, path: string): Promise<void> {
  await page.setInputFiles('#file', path);
  await expect(page.locator('#file-name')).toHaveText(path.split('/').at(-1)!, { timeout: 30_000 });
  await settled(page);
}

/** Waits until the canvas shows the current state. */
export async function settled(page: Page): Promise<void> {
  await expect(page.locator('#stage')).not.toHaveAttribute('aria-busy', /.*/, { timeout: 30_000 });
}

export interface Picture {
  width: number;
  height: number;
  data: Buffer;
}

export async function canvasPicture(page: Page): Promise<Picture> {
  await settled(page);
  const result = await page.evaluate(() => {
    const canvas = document.querySelector('canvas')!;
    const { width, height } = canvas;
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
    let text = '';
    for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
    return { width, height, data: btoa(text) };
  });
  return { ...result, data: Buffer.from(result.data, 'base64') };
}

/** Decodes a file with the browser's own decoder, not with our engine. */
export async function decodeWithBrowser(page: Page, bytes: Buffer, type: string): Promise<Picture> {
  const result = await page.evaluate(
    async ([base64, type]) => {
      const bytes = Uint8Array.from(atob(base64!), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: type! }));
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      let text = '';
      for (let i = 0; i < data.length; i += 8192) text += String.fromCharCode(...data.subarray(i, i + 8192));
      return { width: image.width, height: image.height, data: btoa(text) };
    },
    [bytes.toString('base64'), type],
  );
  return { ...result, data: Buffer.from(result.data, 'base64') };
}

export async function exportFile(page: Page, format: 'jpeg' | 'png'): Promise<{ name: string; bytes: Buffer }> {
  await page.click('#export');
  await page.check(`#format-${format}`);
  await expect(page.locator('#download')).toBeEnabled({ timeout: 60_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const bytes = await readFile(await download.path());
  return { name: download.suggestedFilename(), bytes };
}

export function largestDifference(a: Picture, b: Picture): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let largest = 0;
  for (let i = 0; i < a.data.length; i++) largest = Math.max(largest, Math.abs(a.data[i]! - b.data[i]!));
  return largest;
}

export function meanDifference(a: Picture, b: Picture): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(a.data[i]! - b.data[i]!);
  return sum / a.data.length;
}

export function pixel(p: Picture, x: number, y: number): number[] {
  const i = (y * p.width + x) * 4;
  return [...p.data.subarray(i, i + 4)];
}

export function turnedRight(p: Picture): Picture {
  const data = Buffer.alloc(p.data.length);
  for (let y = 0; y < p.width; y++) {
    for (let x = 0; x < p.height; x++) data.set(pixel(p, y, p.height - 1 - x), (y * p.height + x) * 4);
  }
  return { width: p.height, height: p.width, data };
}

/** Moves a slider with real input events, like one short drag. */
export async function setSlider(page: Page, id: string, value: number): Promise<void> {
  await page.locator(`#${id}`).fill(String(value));
}
