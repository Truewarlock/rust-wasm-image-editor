import { defineConfig, devices } from '@playwright/test';

const LARGE = /large\.spec/;

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/make-photos.ts',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  // No retries: a test that only sometimes passes is a failure.
  retries: 0,
  workers: process.env['CI'] ? 2 : 6,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // On GitHub, failures also show up as annotations on the run.
  reporter: process.env['CI'] ? [['list'], ['github']] : 'list',
  use: { viewport: { width: 1280, height: 800 } },
  projects: [
    { name: 'chromium', testIgnore: LARGE, use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', testIgnore: LARGE, use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', testIgnore: LARGE, use: { ...devices['Desktop Safari'] } },
    // Needs gigabytes of memory and measures time, so one test at a time, after all others.
    {
      name: 'large',
      testMatch: LARGE,
      dependencies: ['chromium', 'firefox', 'webkit'],
      fullyParallel: false,
      workers: 1,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
