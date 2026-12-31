import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, fixturePath, openFile, start, test } from './helpers';

async function check(page: Page, screen: string): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const bad = violations
    .filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .map(({ id, nodes }) => `${screen}: ${id} on ${nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(bad).toEqual([]);
}

for (const [name, viewport] of [['wide', { width: 1280, height: 800 }], ['narrow', { width: 390, height: 800 }]] as const) {
  test(`every screen passes axe, ${name}`, async ({ page, site }) => {
    await page.setViewportSize(viewport);
    await start(page, site);
    await check(page, 'welcome');
    await page.setInputFiles('#file', fixturePath('cmyk.jpg'));
    await expect(page.locator('#notice')).toBeVisible();
    await check(page, 'error message');
    await openFile(page, fixturePath('plain.png'));
    await check(page, 'editor');
    await page.click('#tool-crop');
    await check(page, 'crop');
    await page.click('#tool-redact');
    await page.click('#redact-add');
    await page.click('#redact-add');
    await check(page, 'redact');
    await page.setInputFiles('#layer-file', fixturePath('gps.jpg'));
    await expect(page.locator('#layers li')).toHaveCount(2);
    await check(page, 'layers, moving');
    await page.click('#tool-copy');
    await check(page, 'layers, copying an area');
    await page.click('#layers button >> nth=1');
    await expect(page.locator('#opacity')).toBeDisabled();
    await check(page, 'layers, one with redactions selected');
    await page.click('#export');
    await page.check('#format-jpeg');
    await check(page, 'export dialog, working');
    await expect(page.locator('#download')).toBeEnabled();
    await check(page, 'export dialog');
  });
}
