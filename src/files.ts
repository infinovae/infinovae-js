/**
 * Files both ways: what a download answers, and the form an upload sends.
 */
import type { NamedBlob } from './types.js';

/**
 * A file Infinovae answered: a PDF, a CSV export, an attachment. The body is
 * read once, by whichever of `blob()`, `arrayBuffer()`, `text()` or `body`
 * comes first.
 */
export interface FileResponse {
  /** The name the server gave it (`Content-Disposition`), if any. */
  readonly filename: string | undefined;
  /** Its media type, as `application/pdf`. */
  readonly contentType: string;
  /** Its size in bytes, when the server said it. */
  readonly size: number | undefined;
  /** The body as a stream, to write it somewhere without holding it in memory. */
  readonly body: ReadableStream<Uint8Array> | null;
  /** The underlying answer, headers included. */
  readonly response: Response;
  blob(): Promise<Blob>;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export function fileResponse(response: Response): FileResponse {
  const length = response.headers.get('content-length');
  return {
    filename: filenameOf(response.headers.get('content-disposition')),
    contentType: response.headers.get('content-type') ?? 'application/octet-stream',
    size: length !== null && /^\d+$/.test(length) ? Number(length) : undefined,
    get body() {
      return response.body;
    },
    response,
    blob: () => response.blob(),
    arrayBuffer: () => response.arrayBuffer(),
    text: () => response.text(),
  };
}

/**
 * The file name a `Content-Disposition` header gives: `filename*` (RFC 5987,
 * UTF-8) first, then `filename`.
 */
export function filenameOf(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const extended = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(header);
  if (extended) {
    try {
      return decodeURIComponent(extended[2]!.trim().replace(/^"|"$/g, ''));
    } catch {
      // Badly encoded: fall back on the plain name.
    }
  }
  const quoted = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header);
  if (quoted) return quoted[1]!.replace(/\\(.)/g, '$1');
  const bare = /filename\s*=\s*([^;\s]+)/i.exec(header);
  return bare ? bare[1] : undefined;
}

const isNamed = (value: unknown): value is NamedBlob =>
  typeof value === 'object' &&
  value !== null &&
  'data' in value &&
  'filename' in value &&
  typeof (value as NamedBlob).filename === 'string';

function blobOf(data: Blob | Uint8Array, type?: string): Blob {
  if (data instanceof Blob) return type && !data.type ? new Blob([data], { type }) : data;
  // Copied: a Node `Buffer` may be a view on a larger, shared pool.
  return new Blob([new Uint8Array(data)], type ? { type } : {});
}

function append(form: FormData, name: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (isNamed(value)) {
    form.append(name, blobOf(value.data, value.type), value.filename);
  } else if (typeof File !== 'undefined' && value instanceof File) {
    form.append(name, value, value.name);
  } else if (value instanceof Blob) {
    form.append(name, value, 'blob');
  } else if (value instanceof Uint8Array) {
    form.append(name, blobOf(value), 'file');
  } else if (Array.isArray(value)) {
    for (const one of value) append(form, name, one);
  } else if (typeof value === 'object') {
    form.append(name, JSON.stringify(value));
  } else {
    form.append(name, String(value));
  }
}

/** An upload's fields as a form: files as files, the rest as text. */
export function toFormData(body: Record<string, unknown>): FormData {
  if (body instanceof FormData) return body;
  const form = new FormData();
  for (const [name, value] of Object.entries(body)) append(form, name, value);
  return form;
}
