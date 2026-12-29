import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/** Writes sw.js after the build, with the list of built files and a version made from their content. */
export function serviceWorker(): Plugin {
  let outDir = '';
  return {
    name: 'service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    async closeBundle() {
      const template = await readFile(fileURLToPath(new URL('./sw.template.js', import.meta.url)), 'utf8');
      const names = (await readdir(outDir, { recursive: true, withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(outDir.length + 1).replaceAll('\\', '/'))
        .filter((name) => name !== '_headers' && name !== 'sw.js')
        .sort();
      const hash = createHash('sha256').update(template);
      for (const name of names) hash.update(name).update(await readFile(join(outDir, name)));
      // Response headers are cached with the files, so a change to them is a new version too.
      hash.update(await readFile(join(outDir, '_headers')));
      const paths = names.map((name) => (name === 'index.html' ? '/' : `/${name}`));
      const script = template
        .replace('__VERSION__', hash.digest('hex').slice(0, 16))
        .replace('__FILES__', JSON.stringify(paths));
      await writeFile(join(outDir, 'sw.js'), script);
    },
  };
}
