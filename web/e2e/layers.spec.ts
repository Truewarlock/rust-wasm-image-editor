import type { Page } from '@playwright/test';
import {
  addImage, canvasPicture, decodeWithBrowser, expect, exportFile, fixturePath, largestDifference, meanDifference, openFile, photoPath, pixel,
  setSlider, settled, start, test, turnedRight, type Picture,
} from './helpers';

test.beforeEach(({ page, site }) => start(page, site));

const boxes = (page: Page) => page.locator('.box');
const names = (page: Page) => page.locator('#layers button').allTextContents();
const layerButton = (page: Page, name: string) => page.locator('#layers').getByRole('button', { name, exact: true });

/** Drags on the picture, in fractions of the canvas. */
async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const box = (await page.locator('#canvas').boundingBox())!;
  const at = ([x, y]: [number, number]) => [box.x + x * box.width, box.y + y * box.height] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]));
  await page.mouse.move(...at(to));
  await page.mouse.up();
}

async function exported(page: Page): Promise<Picture> {
  const { bytes } = await exportFile(page, 'png');
  return decodeWithBrowser(page, bytes, 'image/png');
}

async function typeInto(page: Page, id: string, value: number): Promise<void> {
  await page.fill(`#${id}`, String(value));
  await page.locator(`#${id}`).blur();
}

/** Compares only the pixels for which `where` is true. */
function differenceWhere(a: Picture, b: Picture, where: (x: number, y: number) => boolean): number {
  let largest = 0;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      if (where(x, y)) pixel(a, x, y).forEach((v, i) => (largest = Math.max(largest, Math.abs(v - pixel(b, x, y)[i]!))));
    }
  }
  return largest;
}

test('adds, moves, edits, reorders, undoes and exports layers', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  const background = await canvasPicture(page);
  await addImage(page, fixturePath('gps.jpg'));
  expect(await names(page)).toEqual(['Layer 1', 'Background']);
  await expect(page.locator('#tool-move')).toHaveAttribute('aria-pressed', 'true');
  const covered = await canvasPicture(page);

  // Half of the picture to the right. The left half shows the background again, the right one the layer.
  await drag(page, [0.25, 0.5], [0.75, 0.5]);
  await expect(boxes(page)).toHaveAttribute('aria-label', 'Layer 1: left 50%, top 0%, width 100%, height 100%');
  const moved = await canvasPicture(page);
  expect(differenceWhere(moved, background, (x) => x < 31)).toBe(0);
  expect(pixel(moved, 40, 10)).toEqual(pixel(covered, 8, 10));

  // Edits reach the selected layer only.
  await setSlider(page, 'exposure', -1);
  const darker = await canvasPicture(page);
  expect(differenceWhere(darker, background, (x) => x < 31)).toBe(0);
  expect(differenceWhere(darker, moved, (x) => x > 33)).toBeGreaterThan(20);
  await layerButton(page, 'Background').click();
  await expect(page.locator('#exposure')).toHaveValue('0');
  await setSlider(page, 'contrast', -50);
  expect(differenceWhere(await canvasPicture(page), darker, (x) => x > 33)).toBe(0);
  await page.click('#undo');

  await layerButton(page, 'Layer 1').click();
  await setSlider(page, 'opacity', 50);
  const faint = await canvasPicture(page);
  expect(differenceWhere(faint, darker, (x) => x > 33)).toBeGreaterThan(5);
  expect(largestDifference(await exported(page), faint)).toBe(0);

  await page.click('#layer-down');
  expect(await names(page)).toEqual(['Background', 'Layer 1']);
  expect(largestDifference(await canvasPicture(page), background)).toBe(0);
  await page.click('#undo');
  await page.getByLabel('Show Background').uncheck();
  expect(pixel(await canvasPicture(page), 5, 5)[3]).toBe(0);
  await page.click('#undo');
  expect(largestDifference(await canvasPicture(page), faint)).toBe(0);

  for (let i = 0; i < 4; i++) await page.click('#undo');
  expect(await names(page)).toEqual(['Background']);
  expect(largestDifference(await canvasPicture(page), background)).toBe(0);
  await expect(page.locator('#undo')).toBeDisabled();
  for (let i = 0; i < 4; i++) await page.click('#redo');
  expect(largestDifference(await canvasPicture(page), faint)).toBe(0);
});

test('an area can be copied to a new layer and moved', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  const source = await canvasPicture(page);
  await page.click('#tool-copy');
  for (const [field, value] of [['w', 25], ['h', 25], ['x', 0], ['y', 0]] as const) await typeInto(page, `rect-${field}`, value);
  await expect(page.locator('#undo')).toBeDisabled();
  await page.click('#copy-make');
  expect(await names(page)).toEqual(['Layer 1', 'Background']);
  expect(largestDifference(await canvasPicture(page), source)).toBe(0);

  await typeInto(page, 'rect-x', 50);
  await typeInto(page, 'rect-y', 50);
  const result = await exported(page);
  for (const [x, y] of [[0, 0], [15, 11], [7, 3]] as const) expect(pixel(result, 32 + x, 24 + y)).toEqual(pixel(source, x, y));
  expect(differenceWhere(result, source, (x, y) => x < 32 || x >= 48 || y < 24 || y >= 36)).toBe(0);
});

test('turning and flipping the picture keeps every layer in place', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await addImage(page, fixturePath('transparent.png'));
  await typeInto(page, 'rect-w', 50);
  await typeInto(page, 'rect-x', 37.5);
  await typeInto(page, 'rect-y', -25);
  await page.click('#layer-flip-h');
  await page.click('#layer-unscaled');
  const before = await exported(page);
  await page.click('#rotate-right');
  expect(largestDifference(await exported(page), turnedRight(before))).toBe(0);
  await page.click('#flip-h');
  await page.click('#flip-v');
  await page.click('#rotate-right');
  expect(largestDifference(await exported(page), before)).toBe(0);
});

test('a redaction stays on its layer when the layer moves', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  const background = await canvasPicture(page);
  await addImage(page, fixturePath('gps.jpg'));
  await setSlider(page, 'opacity', 50);
  await page.click('#tool-redact');
  await drag(page, [0.25, 0.25], [0.5, 0.5]);
  await expect(page.locator('#opacity')).toBeDisabled();
  await expect(page.locator('#opacity')).toHaveValue('100');
  expect(pixel(await canvasPicture(page), 24, 18)).toEqual([0, 0, 0, 255]);

  await page.click('#tool-move');
  await typeInto(page, 'rect-x', 50);
  const result = await exported(page);
  expect(pixel(result, 24 + 32, 18)).toEqual([0, 0, 0, 255]);
  expect(pixel(result, 24, 18)).toEqual(pixel(background, 24, 18));

  // The box can still be changed at the layer's new place.
  await page.click('#tool-redact');
  await expect(boxes(page)).toHaveAttribute('aria-label', /left 25%, top 25%/);
  await drag(page, [0.8, 0.4], [0.8, 0.65]);
  await expect(boxes(page)).toHaveAttribute('aria-label', /left 25%, top 50%/);
});

test('crop and output size apply to the whole picture', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await addImage(page, fixturePath('gps.jpg'));
  await typeInto(page, 'rect-x', 50);
  const whole = await exported(page);
  await page.click('#tool-crop');
  await typeInto(page, 'rect-w', 75);
  await page.click('#tool-crop');
  const cropped = await exported(page);
  expect([cropped.width, cropped.height]).toEqual([48, 48]);
  for (const [x, y] of [[0, 0], [30, 5], [47, 47]] as const) expect(pixel(cropped, x, y)).toEqual(pixel(whole, x, y));
  await typeInto(page, 'width', 96);
  const large = await exported(page);
  expect([large.width, large.height]).toEqual([96, 96]);
  expect(largestDifference(large, await canvasPicture(page))).toBe(0);
});

test('a click selects the layer under the pointer', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await addImage(page, fixturePath('gps.jpg'));
  await typeInto(page, 'rect-w', 25);
  await typeInto(page, 'rect-x', 70);
  const canvas = (await page.locator('#canvas').boundingBox())!;
  await page.mouse.click(canvas.x + canvas.width * 0.2, canvas.y + canvas.height * 0.8);
  await expect(layerButton(page, 'Background')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#rect-title')).toHaveText('Background');
  await page.mouse.click(canvas.x + canvas.width * 0.8, canvas.y + canvas.height * 0.1);
  await expect(layerButton(page, 'Layer 1')).toHaveAttribute('aria-pressed', 'true');
});

test('a failed image leaves the picture as it was, and freed images can be added again', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await addImage(page, fixturePath('gps.jpg'));
  const before = await canvasPicture(page);
  await page.setInputFiles('#layer-file', fixturePath('cmyk.jpg'));
  await expect(page.locator('#notice-text')).toHaveText(/CMYK/);
  expect(largestDifference(await canvasPicture(page), before)).toBe(0);
  await page.click('#dismiss');

  // Undo, then a new edit: nothing can bring the first layer back, so its image is freed.
  await page.click('#undo');
  await setSlider(page, 'exposure', 0.5);
  await addImage(page, fixturePath('gps.jpg'));
  await page.click('#layer-duplicate');
  expect(await names(page)).toEqual(['Layer 3', 'Layer 2', 'Background']);
  await page.click('#layer-delete');
  await expect(layerButton(page, 'Layer 2')).toBeFocused();
  expect(largestDifference(await exported(page), await canvasPicture(page))).toBe(0);
});

test('layers survive a real crash', async ({ page, site }) => {
  const { readFile } = await import('node:fs/promises');
  const wasm = site.requests.find((path) => path.endsWith('.wasm'))!;
  site.overrides.set(wasm, await readFile(new URL('./crash-wasm/engine_wasm_bg.wasm', import.meta.url)));
  const fresh = await page.context().browser()!.newContext();
  const other = await fresh.newPage();
  await start(other, site);
  await openFile(other, fixturePath('plain.png'));
  await addImage(other, fixturePath('gps.jpg'));
  await typeInto(other, 'rect-x', 50);
  const before = await canvasPicture(other);
  await setSlider(other, 'exposure', 1.25);
  await expect(other.locator('#notice-text')).toHaveText(/stopped unexpectedly/);
  await other.click('#undo');
  await other.click('#reopen');
  await expect(other.locator('#export')).toBeEnabled();
  expect(largestDifference(await canvasPicture(other), before)).toBe(0);
  await fresh.close();
});

test('dragging a layer quickly ends on its final place, as one undo step', async ({ page }) => {
  await openFile(page, photoPath(4000, 3000, 1));
  await addImage(page, photoPath(4000, 3000, 2));
  await typeInto(page, 'rect-w', 40);
  const before = await canvasPicture(page);
  const box = (await boxes(page).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 0; i <= 60; i++) await page.mouse.move(x + 80 * Math.sin(i / 6), y + i);
  await page.mouse.up();
  const after = await canvasPicture(page);
  expect(meanDifference(after, before)).toBeGreaterThan(1);
  await page.click('#undo');
  expect(largestDifference(await canvasPicture(page), before)).toBe(0);
  await page.click('#redo');
  expect(largestDifference(await canvasPicture(page), after)).toBe(0);
});

async function tabTo(page: Page, id: string, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (await page.evaluate((id) => document.activeElement?.id === id, id)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`#${id} can't be reached with ${key}`);
}

test('layers work with only the keyboard', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  const source = await canvasPicture(page);
  const chooser = page.waitForEvent('filechooser');
  await tabTo(page, 'layer-add');
  await page.waitForTimeout(500);
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(fixturePath('gps.jpg'));
  await expect(page.locator('#layers li')).toHaveCount(2);
  await settled(page);

  // Shift+Tab from the panel leads back to the layer on the picture.
  for (let i = 0; i < 40 && !(await boxes(page).evaluate((box) => box === document.activeElement)); i++) await page.keyboard.press('Shift+Tab');
  await expect(boxes(page)).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(boxes(page)).toHaveAttribute('aria-label', 'Layer 1: left 5%, top 0%, width 99%, height 99%');
  await tabTo(page, 'opacity');
  await page.keyboard.press('Home');
  await expect(page.locator('#opacity')).toHaveValue('0');
  expect(largestDifference(await canvasPicture(page), source)).toBe(0);
  await tabTo(page, 'layer-down', 'Shift+Tab');
  await page.keyboard.press('Enter');
  expect(await names(page)).toEqual(['Background', 'Layer 1']);
  await tabTo(page, 'undo', 'Shift+Tab');
  await page.keyboard.press('Enter');
  expect(await names(page)).toEqual(['Layer 1', 'Background']);
  await tabTo(page, 'layer-delete');
  await page.keyboard.press('Enter');
  await expect(layerButton(page, 'Background')).toBeFocused();
  expect(await names(page)).toEqual(['Background']);
});

test('a layer stays usable at extreme sizes', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await addImage(page, photoPath(4000, 3000, 1));
  // 200 to 1 in canvas fractions, so that typing one side could make the other one far too long.
  await page.uncheck('#layer-keep-shape');
  await typeInto(page, 'rect-h', 2);
  await page.check('#layer-keep-shape');
  await typeInto(page, 'rect-h', 2000);
  await settled(page);
  await expect(page.locator('#rect-w')).toHaveValue('2000');
  await expect(page.locator('#notice')).toBeHidden();
  await exported(page);
});

test('cropping with a chosen size never makes the file too large', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await typeInto(page, 'width', 7000);
  await page.click('#tool-crop');
  await typeInto(page, 'rect-w', 10);
  await settled(page);
  await expect(page.locator('#notice')).toBeHidden();
  const [width, height] = await Promise.all(['#width', '#height'].map(async (id) => Number(await page.inputValue(id))));
  expect(width! * height!).toBeLessThanOrEqual(50_000_000);
  expect(height).toBeLessThanOrEqual(16384);
});

test('nothing can be exported while another image is opening', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  // Read in the page, because opening can be over before the test could look.
  const states = await page.evaluate(async () => {
    const button = document.querySelector<HTMLButtonElement>('#export')!;
    const input = document.querySelector<HTMLInputElement>('#file')!;
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1, 2, 3])], 'broken.png'));
    input.files = data.files;
    input.dispatchEvent(new Event('change'));
    const during = button.disabled;
    while (document.querySelector<HTMLElement>('#notice')!.hidden) await new Promise((resolve) => setTimeout(resolve, 5));
    return { during, after: button.disabled };
  });
  expect(states).toEqual({ during: true, after: false });
});

/** Keeps files from being read until `release-file` is dispatched. */
async function holdFiles(page: Page): Promise<void> {
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      await new Promise((resolve) => addEventListener('release-file', resolve, { once: true }));
      return read.call(this);
    };
  });
}

test('a layer added while the export dialog is open still counts as unexported', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await holdFiles(page);
  await page.setInputFiles('#layer-file', fixturePath('gps.jpg'));
  await page.click('#export');
  await expect(page.locator('#download')).toBeEnabled();
  await page.evaluate(() => dispatchEvent(new Event('release-file')));
  await expect(page.locator('#layers li')).toHaveCount(2);
  await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const warns = await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
  expect(warns).toBe(true);
});

test('an image that arrives when the picture is full is not added', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  for (let i = 0; i < 18; i++) await page.click('#layer-duplicate');
  await holdFiles(page);
  await page.setInputFiles('#layer-file', fixturePath('gps.jpg'));
  await page.click('#layer-duplicate');
  await expect(page.locator('#layers li')).toHaveCount(20);
  await page.evaluate(() => dispatchEvent(new Event('release-file')));
  await expect(page.locator('#notice-text')).toHaveText(/at most 20 layers/);
  await expect(page.locator('#layers li')).toHaveCount(20);
  await exported(page);
});
