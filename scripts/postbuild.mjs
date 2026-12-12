/**
 * After the two `tsc` builds (ESM in dist/esm, CommonJS in dist/cjs):
 * - dist/cjs is marked CommonJS;
 * - the generated types are shipped once: the CommonJS declarations of
 *   `generated/types` and `generated/api` only point to the ESM ones (they
 *   are types, which cross module formats freely);
 * - the empty modules the type-only files compile to are dropped.
 */
import { readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).pathname;

await writeFile(join(dist, 'cjs', 'package.json'), '{\n  "type": "commonjs"\n}\n');

for (const format of ['esm', 'cjs']) {
  const types = join(dist, format, 'generated', 'types');
  for (const file of await readdir(types)) {
    if (file.endsWith('.js')) await rm(join(types, file));
  }
}

for (const folder of ['types', 'api']) {
  const cjs = join(dist, 'cjs', 'generated', folder);
  for (const file of await readdir(cjs)) {
    if (!file.endsWith('.d.ts')) continue;
    const module = file.slice(0, -'.d.ts'.length);
    await writeFile(join(cjs, file), `export type * from '../../../esm/generated/${folder}/${module}.js';\n`);
  }
}
