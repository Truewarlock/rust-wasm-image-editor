// Runs src/handler.ts on a Node thread. Node strips the types itself.
import { registerHooks } from 'node:module';
import { parentPort } from 'node:worker_threads';

registerHooks({
  resolve(specifier, context, next) {
    const bare = specifier.startsWith('./') && !/\.\w+$/.test(specifier);
    return next(bare ? `${specifier}.ts` : specifier, context);
  },
});
const { createHandler } = await import('../src/handler.ts');
const handle = createHandler((response, transfer = []) => parentPort.postMessage(response, transfer));
parentPort.on('message', (request) => void handle(request));
