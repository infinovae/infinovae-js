/**
 * Generates `src/generated/` from Infinovae's public contract.
 *
 *   node scripts/generate.ts [path/to/openapi.public.json]
 *
 * The contract path comes from the first argument, else `INFINOVAE_CONTRACT`,
 * else `../infinovae/packages/contracts/openapi.public.json` (a checkout of
 * Infinovae next to this repository). Needs Node >= 22.18 (type stripping).
 *
 * Output, one set per module (the operation's first tag):
 * - `src/generated/types/<module>.d.ts`: openapi-typescript's types for that
 *   module's operations and the schemas they refer to;
 * - `src/generated/api/<module>.ts`: the facade's types (`client.invoice.list`)
 *   and the runtime table of the module's operations;
 * - `src/generated/index.ts`: every module put together, and the contract's version.
 *
 * Nothing in `src/generated/` is ever edited by hand: change this script, or
 * the contract, and generate again.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import openapiTS, { astToString } from 'openapi-typescript';
import ts from 'typescript';

type Node = Record<string, unknown>;
interface Operation extends Node {
  operationId: string;
  tags?: string[];
  parameters?: Node[];
  requestBody?: { required?: boolean; content?: Record<string, unknown> };
  responses?: Record<string, Node>;
  summary?: string;
  description?: string;
  deprecated?: boolean;
  'x-list'?: boolean;
  'x-permission'?: string[];
}
interface Document extends Node {
  info: { version: string; title: string };
  paths: Record<string, Record<string, Operation>>;
  components?: Record<string, Record<string, unknown>>;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const contractPath = resolve(
  process.argv[2] ??
    process.env['INFINOVAE_CONTRACT'] ??
    join(root, '..', 'infinovae', 'packages', 'contracts', 'openapi.public.json'),
);
const out = join(root, 'src', 'generated');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

// Flags of the runtime table; mirrored in `src/operation.ts`.
const F_JSON = 1;
const F_MULTIPART = 2;
const F_PAGED = 4;
const F_NOT_A_LIST = 8;
const F_QUERY = 16;

// Names a facade node can never take: the client's own members, an object's
// or a function's built-in properties.
const RESERVED_TOP = new Set([
  'request',
  'paginate',
  'namespace',
  'call',
  'pages',
  'baseUrl',
  'rateLimit',
  'options',
  'constructor',
  'then',
]);
const RESERVED_ANY = new Set(['__proto__', 'constructor', 'prototype', 'toString', 'valueOf']);
const RESERVED_ON_FUNCTION = new Set(['name', 'length', 'call', 'apply', 'bind', 'caller', 'arguments']);
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const JS_RESERVED = new Set(
  'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await arguments eval'.split(
    ' ',
  ),
);

const document = JSON.parse(await readFile(contractPath, 'utf8')) as Document;
const version = document.info.version;
console.log(`contract: ${contractPath} (version ${version})`);

// ---------------------------------------------------------------------------
// Amounts and quantities: their scale said in the generated documentation.

function markScaled(node: unknown): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const one of node) markScaled(one);
    return;
  }
  const object = node as Node;
  for (const [marker, what] of [
    ['x-money', 'Money'],
    ['x-quantity', 'Quantity'],
  ] as const) {
    const scaled = object[marker] as { scale?: number } | undefined;
    if (scaled && typeof scaled.scale === 'number') {
      const note = `${what}: an integer in minor units at scale ${scaled.scale} (\`Money.fromMinor(value, ${scaled.scale})\`).`;
      object['description'] = object['description'] ? `${String(object['description'])}\n\n${note}` : note;
    }
  }
  for (const value of Object.values(object)) markScaled(value);
}
markScaled(document);

// ---------------------------------------------------------------------------
// The contract cut by module, as Infinovae's `splitByModule` does.

const NAMED = '#/components/schemas/';
function referred(paths: unknown, schemas: Record<string, unknown>): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  const queue: unknown[] = [paths];
  while (queue.length) {
    const node = queue.pop();
    if (!node || typeof node !== 'object') continue;
    const ref = (node as Node)['$ref'];
    if (typeof ref === 'string' && ref.startsWith(NAMED)) {
      const name = ref.slice(NAMED.length);
      if (!(name in kept) && name in schemas) {
        kept[name] = schemas[name];
        queue.push(schemas[name]);
      }
    }
    queue.push(...Object.values(node));
  }
  return Object.fromEntries(Object.entries(kept).sort(([a], [b]) => (a < b ? -1 : 1)));
}

interface Op {
  id: string;
  method: string;
  path: string;
  operation: Operation;
  module: string;
}
const byModule = new Map<string, Op[]>();
for (const [path, item] of Object.entries(document.paths)) {
  for (const method of METHODS) {
    const operation = item[method];
    if (!operation) continue;
    const module = operation.tags?.[0];
    if (!module) throw new Error(`${method.toUpperCase()} ${path}: no tag`);
    if (!operation.operationId) throw new Error(`${method.toUpperCase()} ${path}: no operationId`);
    const list = byModule.get(module) ?? [];
    list.push({ id: operation.operationId, method, path, operation, module });
    byModule.set(module, list);
  }
}
const modules = [...byModule.keys()].sort();

// ---------------------------------------------------------------------------
// What each operation takes and answers.

const pathParams = (path: string) => [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!);
const success = (operation: Operation) =>
  Object.keys(operation.responses ?? {})
    .filter((status) => /^2\d\d$/.test(status))
    .sort();
const BINARY = (type: string) => !/json/.test(type);

function isPaged(operation: Operation): boolean {
  if (operation['x-list'] === false) return false;
  const ok = operation.responses?.['200'] as Node | undefined;
  const schema = (ok?.['content'] as Node | undefined)?.['application/json'] as Node | undefined;
  const properties = (schema?.['schema'] as Node | undefined)?.['properties'] as Node | undefined;
  const data = properties?.['data'] as Node | undefined;
  const meta = properties?.['meta'] as Node | undefined;
  const metaProps = meta?.['properties'] as Node | undefined;
  const queries = new Set(
    (operation.parameters ?? []).filter((p) => p['in'] === 'query').map((p) => p['name']),
  );
  return Boolean(
    data?.['type'] === 'array' &&
      metaProps?.['total'] &&
      metaProps?.['page'] &&
      metaProps?.['limit'] &&
      queries.has('page'),
  );
}

function flagsOf(op: Op): number {
  const content = op.operation.requestBody?.content ?? {};
  let flags = 0;
  if ('application/json' in content) flags |= F_JSON;
  else if ('multipart/form-data' in content) flags |= F_MULTIPART;
  if (isPaged(op.operation)) flags |= F_PAGED;
  if (op.operation['x-list'] === false) flags |= F_NOT_A_LIST;
  if ((op.operation.parameters ?? []).some((p) => p['in'] === 'query')) flags |= F_QUERY;
  return flags;
}

const quote = (name: string) => (IDENTIFIER.test(name) ? name : `'${name}'`);
function argName(name: string, taken: Set<string>): string {
  let safe = name.replace(/[^\w$]/g, '_');
  if (!IDENTIFIER.test(safe)) safe = `_${safe}`;
  if (JS_RESERVED.has(safe)) safe = `${safe}_`;
  while (taken.has(safe)) safe = `${safe}_`;
  taken.add(safe);
  return safe;
}
const comment = (lines: string[], indent: string) =>
  lines.length === 1
    ? `${indent}/** ${lines[0]!.replace(/\*\//g, '*\\/')} */\n`
    : `${indent}/**\n${lines.map((l) => `${indent} * ${l.replace(/\*\//g, '*\\/')}`.trimEnd()).join('\n')}\n${indent} */\n`;

function signature(op: Op, flags: number): { call: string; all?: string; doc: string } {
  const o = `O['${op.id}']`;
  const taken = new Set(['body', 'query', 'options']);
  const params = pathParams(op.path).map((p) => `${argName(p, taken)}: PathParam`);
  const queryRequired = (op.operation.parameters ?? []).some(
    (p) => p['in'] === 'query' && p['required'] === true,
  );
  const hasQuery = (op.operation.parameters ?? []).some((p) => p['in'] === 'query');
  const args = [...params];
  if (flags & (F_JSON | F_MULTIPART)) {
    const required = op.operation.requestBody?.required === true;
    const kind = flags & F_JSON ? 'JsonBody' : 'MultipartBody';
    args.push(`body${required ? '' : '?'}: ${kind}<${o}>`);
    args.push(
      `options${hasQuery && queryRequired ? '' : '?'}: RequestOptions<${hasQuery ? `QueryOf<${o}>` : 'never'}>`,
    );
  } else {
    if (hasQuery) args.push(`query${queryRequired ? '' : '?'}: QueryOf<${o}>`);
    args.push('options?: RequestOptions');
  }
  // What it answers: JSON, a file, nothing, or what the contract does not say.
  const results: string[] = [];
  for (const status of success(op.operation)) {
    const content = (op.operation.responses?.[status]?.['content'] ?? {}) as Record<string, unknown>;
    const types = Object.keys(content);
    if (!types.length) results.push(status === '204' ? 'void' : 'unknown');
    for (const type of types) {
      if (BINARY(type)) results.push('FileResponse');
      else results.push(`JsonResult<${o}, ${status}>`);
    }
  }
  const result = [...new Set(results)].join(' | ') || 'unknown';
  const doc = [
    ...(op.operation.summary ? [op.operation.summary] : []),
    ...(op.operation.description ? [op.operation.description] : []),
    `\`${op.method.toUpperCase()} ${op.path}\`${
      op.operation['x-permission']?.length
        ? ` · ${op.operation['x-permission'].map((p) => `\`${p}\``).join(', ')}`
        : ''
    }`,
    ...(op.operation['x-list'] === false ? ['Not a paged list: answered whole.'] : []),
    ...(op.operation.deprecated ? ['@deprecated Announced for removal: see the release notes.'] : []),
  ];
  const call = `(${args.join(', ')}): Promise<${result}>`;
  let all: string | undefined;
  if (flags & F_PAGED) {
    const allArgs = [...params];
    allArgs.push(`query${queryRequired ? '' : '?'}: Omit<QueryOf<${o}>, 'page'>`);
    allArgs.push('options?: RequestOptions');
    all = `(${allArgs.join(', ')}): PageIterator<ListItem<${o}>>`;
  }
  return { call, all, doc: doc.join('\n') };
}

// ---------------------------------------------------------------------------
// The facade's tree, from the operationIds.

interface TreeNode {
  op?: Op;
  children: Map<string, TreeNode>;
  /** `listAll`, `lines.listAll`: the pages of a paged list, added beside it. */
  pager?: Op;
}
const tops = new Map<string, { module: string; node: TreeNode }>();
const allIds = new Set<string>();

for (const module of modules) {
  for (const op of byModule.get(module)!) {
    if (allIds.has(op.id)) throw new Error(`duplicate operationId ${op.id}`);
    allIds.add(op.id);
    const [top, ...rest] = op.id.split('.');
    if (!top || RESERVED_TOP.has(top) || RESERVED_ANY.has(top)) {
      throw new Error(`${op.id}: "${top}" cannot be a namespace of the client`);
    }
    let entry = tops.get(top);
    if (!entry) {
      entry = { module, node: { children: new Map() } };
      tops.set(top, entry);
    } else if (entry.module !== module) {
      throw new Error(`${op.id}: namespace "${top}" spans modules ${entry.module} and ${module}`);
    }
    let node = entry.node;
    for (const segment of rest) {
      if (RESERVED_ANY.has(segment)) throw new Error(`${op.id}: "${segment}" is reserved`);
      let child = node.children.get(segment);
      if (!child) {
        child = { children: new Map() };
        node.children.set(segment, child);
      }
      node = child;
    }
    if (node.op) throw new Error(`duplicate operationId ${op.id}`);
    if (!rest.length) throw new Error(`${op.id}: an operation needs a verb after its module`);
    node.op = op;
  }
}

// Pagers: `<last>All` beside every paged list.
for (const { node } of tops.values()) {
  const visit = (parent: TreeNode) => {
    for (const [name, child] of [...parent.children]) {
      visit(child);
      if (child.op && flagsOf(child.op) & F_PAGED) {
        const pagerName = `${name}All`;
        const existing = parent.children.get(pagerName);
        if (existing) throw new Error(`${child.op.id}: its pager "${pagerName}" collides`);
        parent.children.set(pagerName, { children: new Map(), pager: child.op });
      }
    }
  };
  visit(node);
}

// A node both an operation and a namespace is a function with properties.
function checkCallable(node: TreeNode, path: string) {
  if (node.op) {
    for (const name of node.children.keys()) {
      if (RESERVED_ON_FUNCTION.has(name)) {
        throw new Error(`${path}.${name}: a callable namespace cannot have "${name}"`);
      }
    }
  }
  for (const [name, child] of node.children) checkCallable(child, `${path}.${name}`);
}
for (const [top, { node }] of tops) checkCallable(node, top);

function emitNode(node: TreeNode, indent: string): string {
  const inner = `${indent}  `;
  let text = '{\n';
  if (node.op) {
    const s = signature(node.op, flagsOf(node.op));
    text += comment(s.doc.split('\n'), inner);
    text += `${inner}${s.call};\n`;
  }
  for (const [name, child] of [...node.children].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (child.pager) {
      const s = signature(child.pager, flagsOf(child.pager));
      text += comment(
        [
          `Every item of \`${child.pager.method.toUpperCase()} ${child.pager.path}\`, page after page.`,
        ],
        inner,
      );
      text += `${inner}${quote(name)}${s.all!};\n`;
    } else if (child.op && !child.children.size) {
      const s = signature(child.op, flagsOf(child.op));
      text += comment(s.doc.split('\n'), inner);
      text += `${inner}${quote(name)}${s.call};\n`;
    } else {
      text += `${inner}${quote(name)}: ${emitNode(child, inner)};\n`;
    }
  }
  return `${text}${indent}}`;
}

// ---------------------------------------------------------------------------
// Writing.

const HEADER = `// Generated by scripts/generate.ts from Infinovae's public contract ${version}.\n// Never edit by hand: generate again.\n`;
const pascal = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'types'), { recursive: true });
await mkdir(join(out, 'api'), { recursive: true });

const binary = ts.factory.createUnionTypeNode([
  ts.factory.createTypeReferenceNode('Blob'),
  ts.factory.createTypeReferenceNode('Uint8Array'),
]);

/**
 * openapi-typescript's output, lighter: without `paths` (the facade reads
 * `operations`), the empty members and the answers' headers it writes for
 * every operation, and indented by two spaces.
 */
function lighter(text: string): string {
  return text
    .replace(/^export interface paths \{\n[\s\S]*?^\}\n/m, '')
    .replace(/^export type webhooks = Record<string, never>;\n/m, '')
    .replace(/^ *headers: \{\n *\[name: string\]: unknown;\n *\};\n/gm, '')
    .replace(/^ *(header|cookie|requestBody)\?: never;\n/gm, '')
    .replace(/^ *\/\*\* @description Default Response \*\/\n/gm, '')
    .replace(/^((?:    )+)/gm, (indent: string) => ' '.repeat(indent.length / 2));
}

let typesBytes = 0;
let apiBytes = 0;
for (const module of modules) {
  const ops = byModule.get(module)!;
  // Only what the facade's types read: the parameters a caller gives (not
  // headers: the client sets them), the bodies and the successful answers.
  // Refusals are `InfinovaeError`s, typed once.
  const paths: Record<string, Record<string, Operation>> = {};
  for (const op of ops) {
    const lean: Operation = {
      operationId: op.id,
      ...(op.operation.parameters
        ? { parameters: op.operation.parameters.filter((p) => p['in'] === 'path' || p['in'] === 'query') }
        : {}),
      ...(op.operation.requestBody ? { requestBody: op.operation.requestBody } : {}),
      responses: Object.fromEntries(
        Object.entries(op.operation.responses ?? {}).filter(([status]) => /^2/.test(status)),
      ),
    };
    (paths[op.path] ??= {})[op.method] = lean;
  }
  const schemas = (document.components?.['schemas'] ?? {}) as Record<string, unknown>;
  const piece = {
    ...document,
    tags: [{ name: module }],
    paths,
    components: { schemas: referred(paths, schemas) },
  };
  const ast = await openapiTS(piece as never, {
    transform(schema) {
      if ((schema as Node).format === 'binary') return binary;
      return undefined;
    },
  });
  const types = `${HEADER}/* eslint-disable */\n${lighter(astToString(ast))}`;
  typesBytes += Buffer.byteLength(types);
  await writeFile(join(out, 'types', `${module}.d.ts`), types);

  const moduleTops = [...tops].filter(([, entry]) => entry.module === module);
  let api = `${HEADER}import type { operations as O } from '../types/${module}.js';\n`;
  api += `import type {\n  FileResponse,\n  JsonBody,\n  JsonResult,\n  ListItem,\n  MultipartBody,\n  PageIterator,\n  PathParam,\n  QueryOf,\n  RequestOptions,\n} from '../../types.js';\n`;
  api += `import type { OperationRow } from '../../operation.js';\n\n`;
  api += `/** The \`${module}\` module's operations: [operationId, method, path, flags]. */\n`;
  api += `export const operations: readonly OperationRow[] = [\n`;
  for (const op of [...ops].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    api += `  [${JSON.stringify(op.id)}, ${JSON.stringify(op.method)}, ${JSON.stringify(op.path)}, ${flagsOf(op)}],\n`;
  }
  api += `];\n\n`;
  api += `/** The client's namespaces the \`${module}\` module brings. */\n`;
  api += `export interface ${pascal(module)}Api {\n`;
  for (const [top, entry] of moduleTops.sort(([a], [b]) => (a < b ? -1 : 1))) {
    api += `  readonly ${quote(top)}: ${emitNode(entry.node, '  ')};\n`;
  }
  api += `}\n`;
  // Imports a module does not use (no paged list, no file) would fail `noUnusedLocals`.
  for (const name of ['FileResponse', 'JsonBody', 'JsonResult', 'ListItem', 'MultipartBody', 'PageIterator', 'PathParam', 'QueryOf']) {
    const used = new RegExp(`\\b${name}\\b`).test(api.slice(api.indexOf('export const')));
    if (!used) api = api.replace(new RegExp(`\\n  ${name},`), '');
  }
  apiBytes += Buffer.byteLength(api);
  await writeFile(join(out, 'api', `${module}.ts`), api);
}

let index = HEADER;
for (const module of modules) {
  index += `import { operations as ${module}, type ${pascal(module)}Api } from './api/${module}.js';\n`;
}
index += `import type { OperationRow } from '../operation.js';\n\n`;
index += `/** The version of Infinovae whose contract this was generated from. */\n`;
index += `export const CONTRACT_VERSION = ${JSON.stringify(version)};\n\n`;
index += `/** Every operation, by module. */\n`;
index += `export const modules: Readonly<Record<string, readonly OperationRow[]>> = {\n${modules.map((m) => `  ${m},`).join('\n')}\n};\n\n`;
index += `/** Each namespace of the client, and the module it comes from. */\n`;
index += `export const namespaces: Readonly<Record<string, string>> = {\n${[...tops]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([top, entry]) => `  ${quote(top)}: '${entry.module}',`)
  .join('\n')}\n};\n\n`;
index += `/** Every namespace of the client: \`client.invoice\`, \`client.thirdparty\`… */\n`;
index += `export interface InfinovaeApi\n  extends ${modules.map((m) => `${pascal(m)}Api`).join(',\n    ')} {}\n`;
await writeFile(join(out, 'index.ts'), index);

console.log(
  `written: ${modules.length} modules, ${allIds.size} operations, ${tops.size} namespaces; types ${(typesBytes / 1e6).toFixed(2)} MB, facade ${(apiBytes / 1e6).toFixed(2)} MB`,
);
