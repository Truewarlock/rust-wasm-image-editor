// Takes pictures of the production build. Usage: node e2e/screenshots.mjs OUT_FOLDER (from web/)
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const out = process.argv[2];
const photo = process.argv[3];
const server = await preview({ root: '.', preview: { port: 4199 }, logLevel: 'error' });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://localhost:4199/');
  await page.waitForFunction(() => !document.querySelector('#open').disabled);
  await page.screenshot({ path: `${out}/welcome.png` });
  await page.setInputFiles('#file', photo);
  await page.waitForSelector('#panel:not([hidden])');
  await page.click('#tool-redact');
  await page.click('#redact-add');
  await page.waitForSelector('#stage:not([aria-busy])');
  await page.screenshot({ path: `${out}/redact.png` });
  await page.click('#tool-crop');
  await page.selectOption('#aspect', '1:1');
  await page.locator('#contrast').fill('20');
  await page.waitForSelector('#stage:not([aria-busy])');
  await page.screenshot({ path: `${out}/crop.png` });
  await page.click('#export');
  await page.waitForSelector('#download:enabled');
  await page.screenshot({ path: `${out}/export.png` });
  await page.click('#export-cancel');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.screenshot({ path: `${out}/narrow.png` });
} finally {
  await browser.close();
  await server.close();
}
