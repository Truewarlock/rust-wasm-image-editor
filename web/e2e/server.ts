import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  wasm: 'application/wasm',
  svg: 'image/svg+xml',
  webmanifest: 'application/manifest+json',
};

export interface Site {
  url: string;
  /** Paths of every request that reached the server, whoever sent it. */
  requests: string[];
  /** Serves these instead of the built file. */
  overrides: Map<string, string | Buffer>;
  /** Paths served without the `_headers` rules, to check that a test can fail. */
  unprotected: Set<string>;
  close(): Promise<void>;
}

/** Applies the same `_headers` file that the static host uses. */
export function headersFor(rules: string, path: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let applies = false;
  for (const line of rules.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      applies = line.endsWith('*') ? path.startsWith(line.slice(0, -1)) : path === line;
    } else if (applies && line.trim()) {
      const colon = line.indexOf(':');
      headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
    }
  }
  return headers;
}

/** Serves the production build. Without a port it picks a free one, so every test has its own origin. */
export async function serveSite(port = 0): Promise<Site> {
  const rules = await readFile(`${dist}_headers`, 'utf8');
  const requests: string[] = [];
  const overrides: Site['overrides'] = new Map();
  const unprotected = new Set<string>();
  const server = createServer(async (request, response) => {
    let path = new URL(request.url ?? '/', 'http://localhost').pathname;
    requests.push(path);
    if (path === '/') path = '/index.html';
    const headers = unprotected.has(path) ? {} : headersFor(rules, path);
    try {
      if (path.includes('..') || path === '/_headers') throw new Error('not served');
      const body = overrides.get(path) ?? (await readFile(dist + path.slice(1)));
      const type = TYPES[path.split('.').at(-1)!] ?? 'application/octet-stream';
      response.writeHead(200, { 'Cache-Control': 'no-cache', ...headers, 'Content-Type': type }).end(body);
    } catch {
      response.writeHead(404, headers).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}/`,
    requests,
    overrides,
    unprotected,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
