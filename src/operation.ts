/**
 * The generated table's rows, and the facade built from them.
 */

/** [operationId, method, path, flags], as `scripts/generate.ts` writes them. */
export type OperationRow = readonly [id: string, method: string, path: string, flags: number];

/** Takes a JSON body. */
export const F_JSON = 1;
/** Takes a `multipart/form-data` body (an upload). */
export const F_MULTIPART = 2;
/** Answers `{ data, meta: { total, page, limit } }` and takes `page`. */
export const F_PAGED = 4;
/** Marked `x-list: false`: a list answered whole, never paged. */
export const F_NOT_A_LIST = 8;
/** Takes query parameters. */
export const F_QUERY = 16;

/** What runs an operation: the client. */
export interface OperationRunner {
  call(row: OperationRow, args: unknown[]): Promise<unknown>;
  pages(row: OperationRow, args: unknown[]): AsyncIterableIterator<unknown> & { toArray(): Promise<unknown[]> };
}

/** The path's `{parameters}`, in order. */
export function pathParameters(path: string): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!);
}

interface Branch {
  row?: OperationRow;
  pager?: OperationRow;
  children: Map<string, Branch>;
}

/**
 * One namespace of the client (`client.invoice`): the operations whose
 * `operationId` starts with it, as nested objects. A node that is both an
 * operation and a namespace (`project.import` and `project.import.preview`)
 * is a function carrying the deeper ones. Paged lists get `<name>All` beside.
 */
export function buildNamespace(runner: OperationRunner, top: string, rows: readonly OperationRow[]): unknown {
  const root: Branch = { children: new Map() };
  for (const row of rows) {
    const [first, ...rest] = row[0].split('.');
    if (first !== top) continue;
    let branch = root;
    for (const segment of rest) {
      let child = branch.children.get(segment);
      if (!child) branch.children.set(segment, (child = { children: new Map() }));
      branch = child;
    }
    branch.row = row;
  }
  const addPagers = (branch: Branch) => {
    for (const [name, child] of [...branch.children]) {
      addPagers(child);
      if (child.row && child.row[3] & F_PAGED) {
        branch.children.set(`${name}All`, { pager: child.row, children: new Map() });
      }
    }
  };
  addPagers(root);

  const materialize = (branch: Branch): unknown => {
    let node: Record<string, unknown>;
    if (branch.pager) {
      const row = branch.pager;
      return (...args: unknown[]) => runner.pages(row, args);
    }
    if (branch.row) {
      const row = branch.row;
      node = ((...args: unknown[]) => runner.call(row, args)) as unknown as Record<string, unknown>;
    } else {
      node = {};
    }
    for (const [name, child] of branch.children) node[name] = materialize(child);
    return node;
  };
  return materialize(root);
}
