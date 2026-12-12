import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTRACT_VERSION, Infinovae } from '../src/index.js';
import { modules, namespaces } from '../src/generated/index.js';
import { F_NOT_A_LIST, F_PAGED, pathParameters } from '../src/operation.js';
import pkg from '../package.json' with { type: 'json' };

const rows = Object.values(modules).flat();
const client = new Infinovae({ baseUrl: 'https://erp.example.com', fetch: async () => new Response(null, { status: 204 }) });

function reach(id: string): unknown {
  let node: unknown = client;
  for (const segment of id.split('.')) {
    node = (node as Record<string, unknown> | undefined)?.[segment];
  }
  return node;
}

describe('facade', () => {
  it('is generated from the contract of this version', () => {
    expect(CONTRACT_VERSION).toBe(pkg.version);
  });

  it('reaches every operation, each under one name', () => {
    expect(rows.length).toBeGreaterThan(4000);
    const ids = rows.map((row) => row[0]);
    expect(new Set(ids).size).toBe(ids.length);
    const routes = rows.map((row) => `${row[1]} ${row[2]}`);
    expect(new Set(routes).size).toBe(routes.length);
    for (const id of ids) expect(typeof reach(id), id).toBe('function');
  });

  it('puts a pager beside every paged list, and none beside the others', () => {
    for (const [id, , path, flags] of rows) {
      const segments = id.split('.');
      const last = segments.pop()!;
      const parent = reach(segments.join('.')) as Record<string, unknown>;
      const pager = parent[`${last}All`];
      if (flags & F_PAGED) {
        expect(typeof pager, id).toBe('function');
        expect(flags & F_NOT_A_LIST, id).toBe(0);
        expect(path).not.toMatch(/\*/);
      } else {
        const isOperation = rows.some((row) => row[0] === `${segments.join('.')}.${last}All`);
        if (!isOperation) expect(pager, id).toBeUndefined();
      }
    }
  });

  it('has namespaces that do not shadow the client', () => {
    const own = new Set(Object.getOwnPropertyNames(Object.getPrototypeOf(Object.getPrototypeOf(client))));
    for (const top of Object.keys(namespaces)) expect(own.has(top), top).toBe(false);
    expect(Object.keys(namespaces).length).toBeGreaterThan(100);
  });

  it('builds a namespace once', () => {
    expect(client.invoice).toBe(client.invoice);
  });

  it('knows each path parameter', () => {
    for (const [id, , path] of rows) {
      for (const name of pathParameters(path)) expect(name, id).toMatch(/^[\w-]+$/);
    }
  });

  // With Infinovae checked out beside this repository (or INFINOVAE_CONTRACT set):
  // the generated code is that contract's, operation for operation.
  const contract = resolve(process.env['INFINOVAE_CONTRACT'] ?? resolve(import.meta.dirname, '../../infinovae/packages/contracts/openapi.public.json'));
  it.skipIf(!existsSync(contract))('matches the public contract', () => {
    const document = JSON.parse(readFileSync(contract, 'utf8')) as {
      info: { version: string };
      paths: Record<string, Record<string, { operationId?: string }>>;
    };
    const published = new Map<string, string>();
    for (const [path, item] of Object.entries(document.paths)) {
      for (const [method, operation] of Object.entries(item)) {
        if (operation?.operationId) published.set(operation.operationId, `${method} ${path}`);
      }
    }
    const generated = new Map(rows.map(([id, method, path]) => [id, `${method} ${path}`]));
    if (document.info.version === CONTRACT_VERSION) {
      expect([...generated].sort()).toEqual([...published].sort());
    } else {
      // A newer contract: nothing generated may have disappeared or moved.
      for (const [id, route] of generated) expect(published.get(id), id).toBe(route);
    }
  });
});
