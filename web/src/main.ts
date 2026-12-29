import { App } from './app';
import { byId } from './dom';
import { startEngine } from './engine';

// The smallest module that uses a SIMD instruction.
const SIMD_MODULE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
]);

function fail(message: string): void {
  byId('notice-text').textContent = message;
  byId('notice').hidden = false;
}

if (typeof WebAssembly !== 'object' || !WebAssembly.validate(SIMD_MODULE)) {
  fail('This browser is too old for the image editor: it lacks WebAssembly SIMD. Please update it, or use a current version of Chrome, Edge, Firefox or Safari.');
} else {
  try {
    new App(await startEngine());
  } catch {
    fail('The image editor could not start. Reload the page to try again.');
  }
}

/**
 * Browsers look for a new service worker whenever a page starts a worker, and opening an image does
 * that. Opening must not cause a request, so /sw.js has a long cache lifetime, those checks are
 * answered from the cache, and only this function, during page load, asks the server.
 */
async function enableOfflineUse(): Promise<void> {
  const registration = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'all' });
  if (!navigator.serviceWorker.controller || !navigator.onLine) return;
  await fetch('/sw.js', { cache: 'reload' });
  await registration.update();
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Fails when offline or not allowed. The editor works either way.
  enableOfflineUse().catch(() => {});
}
