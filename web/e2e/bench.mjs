// Measures a 12-megapixel photo in Chromium. Usage: npm --prefix web run bench
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const web = fileURLToPath(new URL('..', import.meta.url));
const photo = `${web}e2e/.photos/4000x3000-1.jpg`;
if (!existsSync(photo)) {
  mkdirSync(`${web}e2e/.photos`, { recursive: true });
  execFileSync('cargo', ['run', '--release', '-q', '--example', 'make_photo', '--', photo, '4000', '3000', '1'], { cwd: `${web}..`, stdio: 'inherit' });
}

const server = await createServer({ root: web, server: { port: 0 }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error(e));
  await page.goto(`${server.resolvedUrls.local[0]}e2e/bench.html`);
  await page.waitForFunction(() => 'bench' in window);
  await page.setInputFiles('input', photo);
  const results = await page.evaluate(() => window.bench());
  const wasm = readFileSync(`${web}src/wasm/engine_wasm_bg.wasm`);
  const gzipped = gzipSync(wasm, { level: 9 }).length;
  console.log(`CPU: ${cpus()[0].model.trim()}; Chromium ${browser.version()}`);
  console.log(`Photo: 4000 x 3000, ${statSync(photo).size} bytes. WebAssembly: ${wasm.length} bytes, ${gzipped} gzipped`);
  console.table(results);
  const colour = results['preview, colour only'].median;
  const moving = results['preview, moving one of five layers'].median;
  if (gzipped > 1_500_000 || colour > 100 || moving > 100) {
    console.error('Over budget: 1.5 MB gzipped, 100 ms per colour preview or layer move');
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
