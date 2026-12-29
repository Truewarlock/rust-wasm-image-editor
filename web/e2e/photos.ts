import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

/** Makes a large photo once. Kept outside the repository's history. */
export function photoPath(width: number, height: number, seed: number): string {
  const folder = `${root}web/e2e/.photos`;
  const path = `${folder}/${width}x${height}-${seed}.jpg`;
  if (!existsSync(path)) {
    mkdirSync(folder, { recursive: true });
    const temporary = `${path}.${process.pid}`;
    execFileSync('cargo', ['run', '--release', '-q', '--example', 'make_photo', '--', temporary, `${width}`, `${height}`, `${seed}`], { cwd: root });
    renameSync(temporary, path);
  }
  return path;
}
