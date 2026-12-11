// Prepare the Cloud Run source archive from the app's inputs.
import { mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const dest = resolve(process.argv[2]);
await mkdir(dest, { recursive: false });
for (const dir of ['web', 'poc', 'cloud']) await mkdir(join(dest, dir));
const files = ['web/package.json', 'web/package-lock.json', 'web/next.config.ts', 'web/tsconfig.json', 'web/next-env.d.ts',
  'web/src', 'cloud/package.json', 'cloud/package-lock.json', 'cloud/schema.sql', 'poc/zt411-test3-20261127.json'];
const modules = new Set(['cloud/start.mjs']);
for (const path of modules) {
  const source = await readFile(path, 'utf8');
  for (const [, specifier] of source.matchAll(/(?:from\s+|import\s*)['"](\.{1,2}\/[^'"]+\.mjs)['"]/g)) {
    modules.add(join(path, '..', specifier));
  }
  files.push(path);
}
for (const file of files) await cp(file, join(dest, file), { recursive: true, filter: path => !path.endsWith('/.DS_Store') });
await cp('cloud/Dockerfile', join(dest, 'Dockerfile'));
await writeFile(join(dest, '.gcloudignore'), '.gcloudignore\n');
