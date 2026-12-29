// Keeps the app's own files for offline use. The build fills in the two values below.
const CACHE = 'app-__VERSION__';
const FILES = new Set(__FILES__);

self.addEventListener('install', (event) => {
  // Files under /assets/ have a hash in their name, so a copy the browser already has is fine.
  const requests = [...FILES].map((path) => new Request(path, { cache: path.startsWith('/assets/') ? 'default' : 'no-cache' }));
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(requests)));
  // No skipWaiting: an update waits until every open tab is closed, never during editing.
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name !== CACHE) await caches.delete(name);
      }
      // On the first visit, so that workers started later come from the cache.
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { method, mode, url } = event.request;
  const { origin, pathname } = new URL(url);
  // Only the listed files are ever answered or read. Anything else is not touched.
  if (method !== 'GET' || origin !== self.location.origin || !FILES.has(pathname)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(pathname)) ?? fetch(mode === 'navigate' ? pathname : event.request);
    })(),
  );
});
