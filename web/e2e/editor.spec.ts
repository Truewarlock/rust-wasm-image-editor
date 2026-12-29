import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import {
  canvasPicture, decodeWithBrowser, expect, exportFile, fixturePath, largestDifference, meanDifference, openFile,
  photoPath, pixel, setSlider, settled, start, test, turnedRight,
} from './helpers';

test.beforeEach(({ page, site }) => start(page, site));

test('opens, edits, undoes, redoes and exports', async ({ page }) => {
  await expect(page.getByText('Your images stay on this device.')).toBeVisible();
  await openFile(page, fixturePath('plain.png'));
  const original = await canvasPicture(page);
  const source = await decodeWithBrowser(page, await readFile(fixturePath('plain.png')), 'image/png');
  expect(largestDifference(original, source)).toBe(0);

  await setSlider(page, 'exposure', 0.5);
  await setSlider(page, 'saturation', -40);
  await page.click('#rotate-right');
  const edited = await canvasPicture(page);
  expect([edited.width, edited.height]).toEqual([48, 64]);

  for (let i = 0; i < 3; i++) await page.keyboard.press('ControlOrMeta+z');
  expect(largestDifference(await canvasPicture(page), original)).toBe(0);
  await expect(page.locator('#undo')).toBeDisabled();
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await page.click('#redo');
  await page.click('#redo');
  await expect(page.locator('#redo')).toBeDisabled();
  expect(largestDifference(await canvasPicture(page), edited)).toBe(0);

  const png = await exportFile(page, 'png');
  expect(png.name).toBe('edited.png');
  expect(largestDifference(await decodeWithBrowser(page, png.bytes, 'image/png'), edited)).toBe(0);

  const jpeg = await exportFile(page, 'jpeg');
  expect(jpeg.name).toBe('edited.jpg');
  expect(meanDifference(await decodeWithBrowser(page, jpeg.bytes, 'image/jpeg'), edited)).toBeLessThan(3);
});

test('the export dialog shows the real size and dimensions', async ({ page }) => {
  await openFile(page, fixturePath('gps.jpg'));
  await page.fill('#width', '32');
  await page.locator('#width').blur();
  await expect(page.locator('#height')).toHaveValue('24');
  await page.click('#export');
  await expect(page.locator('#format-jpeg')).toBeChecked();
  await expect(page.locator('#export-dimensions')).toHaveText('32 × 24 px');
  await expect(page.locator('#export-size')).toHaveText(/bytes|KB/);
  const best = await page.locator('#export-size').textContent();
  await setSlider(page, 'quality', 5);
  await expect(page.locator('#export-size')).not.toHaveText(best!);
  await expect(page.locator('#export-size')).toHaveText(/bytes|KB/);
  const shown = await page.locator('#export-size').textContent();
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const bytes = await readFile(await download.path());
  expect(shown).toBe(bytes.length < 1000 ? `${bytes.length} bytes` : `${(bytes.length / 1000).toFixed(1)} KB`);
  expect(bytes.includes('SECRET')).toBe(false);
  expect(await decodeWithBrowser(page, bytes, 'image/jpeg')).toMatchObject({ width: 32, height: 24 });
});

async function dragOnPicture(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  const box = (await page.locator('#overlay').boundingBox())!;
  const at = ([x, y]: [number, number]) => [box.x + x * box.width, box.y + y * box.height] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]));
  await page.mouse.move(...at(to));
  await page.mouse.up();
}

test('redaction and crop stay on the same content after turning', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  const source = await canvasPicture(page);

  await page.click('#tool-redact');
  await dragOnPicture(page, [0.25, 0.25], [0.5, 0.75]);
  await expect(page.locator('.box')).toHaveCount(1);
  await page.click('#tool-crop');
  await dragOnPicture(page, [1, 1], [0.75, 1]);
  await page.click('#tool-crop');
  const cropped = await canvasPicture(page);
  expect([cropped.width, cropped.height]).toEqual([48, 48]);

  await page.click('#rotate-right');
  await page.click('#flip-h');
  await page.click('#rotate-left');
  await page.click('#rotate-left');
  const { bytes } = await exportFile(page, 'png');
  const exported = await decodeWithBrowser(page, bytes, 'image/png');
  // The same steps on the finished picture; two turns left are six turns right.
  let expected = mirrored(turnedRight(cropped));
  for (let i = 0; i < 6; i++) expected = turnedRight(expected);
  expect(largestDifference(exported, expected)).toBe(0);

  // The box hides exactly the content it was drawn over, and nothing else changed.
  let covered = 0;
  for (let y = 0; y < 48; y++) {
    for (let x = 0; x < 48; x++) {
      const inside = x >= 17 && x < 31 && y >= 13 && y < 35;
      const outside = x < 15 || x > 32 || y < 11 || y > 36;
      if (inside) expect(pixel(cropped, x, y)).toEqual([0, 0, 0, 255]);
      if (outside) expect(pixel(cropped, x, y)).toEqual(pixel(source, x, y));
      if (pixel(cropped, x, y).join() === '0,0,0,255') covered++;
    }
  }
  expect(covered).toBeGreaterThan(14 * 22);
});

function mirrored(p: ReturnType<typeof turnedRight>): ReturnType<typeof turnedRight> {
  const data = Buffer.alloc(p.data.length);
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) data.set(pixel(p, p.width - 1 - x, y), (y * p.width + x) * 4);
  }
  return { ...p, data };
}

test('a fast slider drag ends on the final state and is one undo step', async ({ page }) => {
  await openFile(page, photoPath(4000, 3000, 1));
  const original = await canvasPicture(page);
  expect(Math.max(original.width, original.height)).toBe(1600);

  const box = (await page.locator('#exposure').boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  for (let i = 0; i <= 60; i++) await page.mouse.move(box.x + box.width * (0.5 + 0.35 * Math.sin(i / 6)), y);
  await page.mouse.move(box.x + box.width * 0.7, y);
  await page.mouse.up();
  const value = Number(await page.locator('#exposure').inputValue());
  expect(value).toBeGreaterThan(0.5);
  const final = await canvasPicture(page);
  expect(meanDifference(final, original)).toBeGreaterThan(5);

  await page.click('#undo');
  expect(largestDifference(await canvasPicture(page), original)).toBe(0);
  await expect(page.locator('#undo')).toBeDisabled();
  // Rendering the same value on its own must give the same picture.
  await setSlider(page, 'exposure', value);
  expect(largestDifference(await canvasPicture(page), final)).toBe(0);
});

/** Presses Tab, or Shift+Tab to go back, until the element has focus. */
async function tabTo(page: Page, id: string, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (await page.evaluate((id) => document.activeElement?.id === id, id)) return;
    await page.keyboard.press(key);
  }
  throw new Error(`#${id} can't be reached with ${key}`);
}

test('the whole flow works with only the keyboard', async ({ page }) => {
  // Listen first: Playwright needs a moment before it can catch the file dialog.
  const chooser = page.waitForEvent('filechooser');
  await tabTo(page, 'open');
  await page.waitForTimeout(500);
  await page.keyboard.press('Enter');
  await (await chooser).setFiles(fixturePath('plain.png'));
  await expect(page.locator('#file-name')).toHaveText('plain.png');
  const source = await canvasPicture(page);

  await tabTo(page, 'tool-redact');
  await page.keyboard.press('Space');
  await tabTo(page, 'redact-add');
  await page.keyboard.press('Enter');
  await expect(page.locator('.box')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.box')).toHaveAttribute('aria-label', 'Redaction box 1: left 36%, top 40%, width 30%, height 21%');

  await tabTo(page, 'tool-crop');
  await page.keyboard.press('Space');
  await tabTo(page, 'rect-w');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('50');
  await page.keyboard.press('Enter');
  await tabTo(page, 'exposure');
  await page.keyboard.press('ArrowRight');
  await tabTo(page, 'undo', 'Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('#exposure')).toHaveValue('0');
  await tabTo(page, 'export');
  await page.keyboard.press('Enter');
  await expect(page.locator('#download')).toBeEnabled();
  await tabTo(page, 'download');
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Enter')]);
  const result = await decodeWithBrowser(page, await readFile(await download.path()), 'image/png');
  expect([result.width, result.height]).toEqual([32, 48]);
  expect(pixel(result, 2, 2)).toEqual(pixel(source, 2, 2));
  expect(pixel(result, 28, 24)).toEqual([0, 0, 0, 255]);
});

test('opens dropped and pasted files, and keeps edits when a file cannot be opened', async ({ page }) => {
  const give = async (name: string, kind: 'drop' | 'paste') => {
    const base64 = (await readFile(fixturePath(name))).toString('base64');
    await page.evaluate(
      ([base64, name, kind]) => {
        const bytes = Uint8Array.from(atob(base64!), (c) => c.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([bytes], name!));
        const event = new Event(kind!, { bubbles: true, cancelable: true });
        Object.defineProperty(event, kind === 'drop' ? 'dataTransfer' : 'clipboardData', { value: data });
        document.body.dispatchEvent(event);
      },
      [base64, name, kind],
    );
  };
  await give('plain.jpg', 'drop');
  await expect(page.locator('#file-name')).toHaveText('plain.jpg');
  await give('transparent.png', 'paste');
  await expect(page.locator('#file-name')).toHaveText('transparent.png');
  await setSlider(page, 'contrast', 30);
  const edited = await canvasPicture(page);

  // Wait for each question to be answered, so the answers can't be mixed up.
  const refused = page.waitForEvent('dialog').then((dialog) => dialog.dismiss());
  await give('plain.png', 'drop');
  await refused;
  await expect(page.locator('#file-name')).toHaveText('transparent.png');

  const accepted = page.waitForEvent('dialog').then((dialog) => dialog.accept());
  await give('cmyk.jpg', 'drop');
  await accepted;
  await expect(page.locator('#notice-text')).toHaveText(/CMYK/);
  await expect(page.locator('#file-name')).toHaveText('transparent.png');
  expect(largestDifference(await canvasPicture(page), edited)).toBe(0);
  await page.click('#undo');
});

test('comparing shows the original only while the button is held', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  const original = await canvasPicture(page);
  await setSlider(page, 'contrast', 60);
  const edited = await canvasPicture(page);
  await page.locator('#compare').hover();
  await page.mouse.down();
  expect(largestDifference(await canvasPicture(page), original)).toBe(0);
  await page.mouse.up();
  expect(largestDifference(await canvasPicture(page), edited)).toBe(0);
  await page.click('#reset');
});

test('fixed crop shapes hold while resizing', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  await page.click('#tool-crop');
  await page.selectOption('#aspect', '1:1');
  await page.locator('.box').focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowLeft');
  await dragOnPicture(page, [0.5, 0.5], [0.4, 0.4]);
  await page.click('#tool-crop');
  const square = await canvasPicture(page);
  expect(Math.abs(square.width - square.height)).toBeLessThanOrEqual(1);
  expect(square.width).toBeLessThan(48);
});

test('warns before leaving only while edits are not exported', async ({ page }) => {
  await openFile(page, fixturePath('plain.png'));
  const asks = () =>
    page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
  expect(await asks()).toBe(false);
  await setSlider(page, 'blur', 4);
  expect(await asks()).toBe(true);
  await exportFile(page, 'png');
  expect(await asks()).toBe(false);
  await page.click('#undo');
  expect(await asks()).toBe(false);
});

test('recovers from a real crash with the edits kept', async ({ page, site }) => {
  // The same engine with a deliberate panic at exposure 1.25.
  const wasm = site.requests.find((path) => path.endsWith('.wasm'))!;
  site.overrides.set(wasm, await readFile(new URL('./crash-wasm/engine_wasm_bg.wasm', import.meta.url)));
  const fresh = await page.context().browser()!.newContext();
  const other = await fresh.newPage();
  await start(other, site);
  await openFile(other, fixturePath('plain.png'));
  await other.click('#rotate-right');
  await setSlider(other, 'exposure', 1.25);
  await expect(other.locator('#notice-text')).toHaveText(/stopped unexpectedly/);
  await expect(other.locator('#export')).toBeDisabled();
  await other.click('#undo');
  await other.click('#reopen');
  await expect(other.locator('#export')).toBeEnabled();
  expect(await canvasPicture(other)).toMatchObject({ width: 48, height: 64 });
  await expect(other.locator('#notice')).toBeHidden();
  await fresh.close();
});

test('controls move below the picture on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openFile(page, fixturePath('plain.png'));
  await settled(page);
  const stage = (await page.locator('#stage').boundingBox())!;
  const panel = (await page.locator('#panel').boundingBox())!;
  expect(panel.y).toBeGreaterThanOrEqual(stage.y + stage.height - 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test.describe('touch', () => {
  test.use({ hasTouch: true });
  test('a redaction can be drawn and moved with a finger', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Playwright can only drag a finger through Chromium');
    await openFile(page, fixturePath('plain.png'));
    await page.click('#tool-redact');
    const session = await page.context().newCDPSession(page);
    const area = (await page.locator('#overlay').boundingBox())!;
    const drag = async (from: [number, number], to: [number, number]) => {
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: [number, number][]) =>
        session.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: points.map(([x, y]) => ({ x: area.x + x * area.width, y: area.y + y * area.height })),
        });
      await send('touchStart', [from]);
      for (let i = 1; i <= 5; i++) await send('touchMove', [[from[0] + ((to[0] - from[0]) * i) / 5, from[1] + ((to[1] - from[1]) * i) / 5]]);
      await send('touchEnd', []);
    };
    await drag([0.2, 0.2], [0.4, 0.5]);
    await expect(page.locator('.box')).toHaveAttribute('aria-label', /left 20%, top 20%, width 20%, height 30%/);
    await drag([0.3, 0.3], [0.6, 0.4]);
    await expect(page.locator('.box')).toHaveAttribute('aria-label', /left 50%, top 30%, width 20%, height 30%/);
    await page.click('#undo');
    await expect(page.locator('.box')).toHaveAttribute('aria-label', /left 20%, top 20%/);
  });
});
