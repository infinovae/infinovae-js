/**
 * After the two `tsc` builds (ESM in dist/esm, CommonJS in dist/cjs):
 * - dist/cjs is marked CommonJS;
 * - the generated types (`src/generated/types/*.d.ts`, which `tsc` does not
 *   copy) are shipped once, in dist/esm;
 * - the CommonJS declarations of the generated facade only point to the ESM
 *   ones: they are types, which cross module formats freely.
 */
import { copyFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');

await writeFile(join(dist, 'cjs', 'package.json'), '{\n  "type": "commonjs"\n}\n');

const source = join(root, 'src', 'generated', 'types');
const esmTypes = join(dist, 'esm', 'generated', 'types');
await mkdir(esmTypes, { recursive: true });
for (const file of await readdir(source)) {
  if (!file.endsWith('.d.ts')) continue;
  await copyFile(join(source, file), join(esmTypes, file));
}

const cjsApi = join(dist, 'cjs', 'generated', 'api');
for (const file of await readdir(cjsApi)) {
  if (!file.endsWith('.d.ts')) continue;
  const module = file.slice(0, -'.d.ts'.length);
  await writeFile(join(cjsApi, file), `export type * from '../../../esm/generated/api/${module}.js';\n`);
}
