import { expect, start, test } from './helpers';

test('says so when WebAssembly SIMD is missing', async ({ page, site }) => {
  await page.addInitScript(() => (WebAssembly.validate = () => false));
  await page.goto(site.url);
  await expect(page.locator('#notice-text')).toHaveText(/lacks WebAssembly SIMD/);
  await expect(page.locator('#open')).toBeDisabled();
});

test.describe('while starting', () => {
  // Requests can only be held back when no service worker answers them.
  test.use({ serviceWorkers: 'block' });
  test('opening is not offered before the editor is ready, also after a reload', async ({ page, site }) => {
    await start(page, site);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/*.wasm', async (route) => {
      await held;
      await route.continue();
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(500);
    await expect(page.locator('#open')).toBeDisabled({ timeout: 1 });
    await expect(page.locator('#open-large')).toBeDisabled({ timeout: 1 });
    release();
    await expect(page.locator('#open')).toBeEnabled();
  });
});
