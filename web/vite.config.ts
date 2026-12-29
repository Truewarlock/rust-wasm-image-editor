import { defineConfig } from 'vitest/config';
import { serviceWorker } from './build/service-worker';

export default defineConfig({
  build: { target: 'es2022', assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  worker: { format: 'es' },
  plugins: [serviceWorker()],
  test: { include: ['tests/**/*.test.ts'] },
});
