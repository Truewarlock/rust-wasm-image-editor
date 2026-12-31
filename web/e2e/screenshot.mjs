// Updates the picture in the README from the production build. Usage: npm --prefix web run screenshot
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { photoPath } from './photos.ts';
import { serveSite } from './server.ts';

const site = await serveSite();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(site.url);
  await page.locator('#open:enabled').waitFor();
  await page.setInputFiles('#file', photoPath(4000, 3000, 3));
  await page.locator('#panel').waitFor();
  await page.locator('#saturation').fill('-55');
  await page.click('#tool-redact');
  await page.click('#redact-add');
  for (const [field, value] of [['x', 8], ['y', 65]]) {
    await page.fill(`#rect-${field}`, String(value));
    await page.press(`#rect-${field}`, 'Enter');
  }
  await page.setInputFiles('#layer-file', photoPath(4000, 3000, 2));
  await page.locator('#layers li').nth(1).waitFor();
  for (const [field, value] of [['w', 45], ['x', 48], ['y', 12]]) {
    await page.fill(`#rect-${field}`, String(value));
    await page.press(`#rect-${field}`, 'Enter');
  }
  await page.locator('#stage:not([aria-busy])').waitFor();
  await page.screenshot({ path: fileURLToPath(new URL('../../docs/screenshot.png', import.meta.url)) });
} finally {
  await browser.close();
  await site.close();
}
