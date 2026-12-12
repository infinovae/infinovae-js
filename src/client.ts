/**
 * The client: authentication, retries, idempotency keys, refusals as typed
 * errors, the token's rate, pages and files. The operations themselves
 * (`client.invoice.list`) come from the generated table.
 */
import { InfinovaeConnectionError, InfinovaeError, type Problem } from './errors.js';
import { fileResponse, toFormData, type FileResponse } from './files.js';
import { CONTRACT_VERSION, modules, namespaces, type InfinovaeApi } from './generated/index.js';
import {
  buildNamespace,
  F_JSON,
  F_MULTIPART,
  F_NOT_A_LIST,
  F_PAGED,
  F_QUERY,
  pathParameters,
  type OperationRow,
  type OperationRunner,
} from './operation.js';
import type { PageIterator, RateLimit } from './types.js';

export { CONTRACT_VERSION };

/** What `fetch` the client calls: the global one unless given. */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/** What the client is told of each answer, retried ones included. */
export interface ResponseInfo {
  operation: string;
  method: string;
  url: string;
  status: number;
  attempt: number;
  headers: Headers;
}

export interface InfinovaeOptions {
  /**
   * The installation's address, as `https://erp.example.com`. `/api/v1` is
   * added unless already there.
   */
  baseUrl: string;
  /**
   * An API token, `inv_…` (Settings › API), or a function giving one.
   * Never put a token in code that runs in a public browser page.
   */
  token?: string | (() => string | Promise<string>);
  /** A `fetch` of your own (a proxy, a test double). Default: the global one. */
  fetch?: FetchLike;
  /** Each attempt's timeout in milliseconds. Default 60 000. */
  timeoutMs?: number;
  /** Retries after a 429, a 503 or a network failure. Default 2; 0 for none. */
  maxRetries?: number;
  /** The longest `Retry-After` waited for, in seconds; longer, the error is thrown. Default 60. */
  maxRetryAfterSeconds?: number;
  /** Headers sent with every call. */
  headers?: Record<string, string>;
  /** Called on every answer, to log or measure. */
  onResponse?: (info: ResponseInfo) => void;
  /**
   * Allow a token in a browser page. Off by default: a token in a page is
   * readable by anyone who opens it. Only for a page that only its token's
   * owner can reach (an intranet tool, an extension).
   */
  allowBrowser?: boolean;
}

/** A raw request, for what the facade does not cover. */
export interface RawRequest {
  query?: Record<string, unknown>;
  /** A JSON body, or a `FormData` for an upload. */
  body?: unknown;
  idempotencyKey?: string | false;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
}

interface Send {
  operation: string;
  method: string;
  path: string;
  query?: Record<string, unknown> | undefined;
  json?: unknown;
  form?: FormData | undefined;
  idempotencyKey?: string | false | undefined;
  headers?: Record<string, string> | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
  maxRetries?: number | undefined;
}

/** Methods a server may receive twice without harm (RFC 9110). */
const IDEMPOTENT = new Set(['GET', 'HEAD', 'OPTIONS', 'PUT', 'DELETE']);
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8_000;

function randomKey(): string {
  const crypto = (globalThis as { crypto?: Crypto }).crypto;
  if (crypto?.randomUUID) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function queryString(query: Record<string, unknown> | undefined): string {
  if (!query) return '';
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    for (const one of Array.isArray(value) ? value : [value]) {
      if (one === undefined || one === null) continue;
      search.append(name, one instanceof Date ? one.toISOString() : typeof one === 'object' ? JSON.stringify(one) : String(one));
    }
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** `Retry-After`: seconds, or an HTTP date. */
export function retryAfterSeconds(value: string | null, now = Date.now()): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  if (/^\d+(\.\d+)?$/.test(value.trim())) return Number(value.trim());
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}

/** The token's rate, from the `X-RateLimit-*` headers. */
export function rateLimitOf(headers: Headers): RateLimit | undefined {
  const limit = headers.get('x-ratelimit-limit');
  const remaining = headers.get('x-ratelimit-remaining');
  const reset = headers.get('x-ratelimit-reset');
  if (limit === null || remaining === null) return undefined;
  return { limit: Number(limit), remaining: Number(remaining), reset: reset === null ? 0 : Number(reset) };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const isJson = (type: string | null) => !!type && /[/+]json\b/i.test(type);

/** A call's answer, read: JSON, nothing, or a file left unread. */
type Answer = { response: Response; value: unknown };

class Client implements OperationRunner {
  readonly #options: Required<Pick<InfinovaeOptions, 'timeoutMs' | 'maxRetries' | 'maxRetryAfterSeconds'>> &
    InfinovaeOptions;
  readonly #base: string;
  readonly #fetch: FetchLike;
  readonly #namespaces = new Map<string, unknown>();
  #rateLimit: RateLimit | undefined;

  constructor(options: InfinovaeOptions) {
    if (!options?.baseUrl) throw new TypeError('Infinovae: baseUrl is required');
    if (
      options.token &&
      !options.allowBrowser &&
      typeof (globalThis as { document?: unknown }).document !== 'undefined'
    ) {
      throw new Error(
        'Infinovae: an API token in a browser page can be read by anyone who opens it. Call the API from a server; see the README (allowBrowser).',
      );
    }
    this.#options = {
      ...options,
      timeoutMs: options.timeoutMs ?? 60_000,
      maxRetries: options.maxRetries ?? 2,
      maxRetryAfterSeconds: options.maxRetryAfterSeconds ?? 60,
    };
    const base = options.baseUrl.replace(/\/+$/, '');
    this.#base = /\/api\/v1$/.test(base) ? base : `${base}/api/v1`;
    if (!options.fetch && typeof globalThis.fetch !== 'function') {
      throw new Error('Infinovae: no fetch available; pass options.fetch');
    }
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  /** The API's address, `/api/v1` included. */
  get baseUrl(): string {
    return this.#base;
  }

  /** The token's rate, as the last answer said it (`X-RateLimit-*`). */
  get rateLimit(): RateLimit | undefined {
    return this.#rateLimit;
  }

  /** @internal The namespace `client.<top>`, built on first use. */
  namespace(top: string): unknown {
    let built = this.#namespaces.get(top);
    if (!built) {
      const module = namespaces[top];
      built = buildNamespace(this, top, module ? (modules[module] ?? []) : []);
      this.#namespaces.set(top, built);
    }
    return built;
  }

  /**
   * Any call, by method and path under `/api/v1`: for an operation the
   * facade does not cover. Answers the JSON, `undefined`, or a `FileResponse`.
   */
  async request<T = unknown>(method: string, path: string, request: RawRequest = {}): Promise<T> {
    const upper = method.toUpperCase();
    const form = typeof FormData !== 'undefined' && request.body instanceof FormData ? request.body : undefined;
    const answer = await this.#send({
      operation: `${upper} ${path}`,
      method: upper,
      path: path.startsWith('/') ? path : `/${path}`,
      query: request.query,
      ...(form ? { form } : request.body === undefined ? {} : { json: request.body }),
      idempotencyKey: request.idempotencyKey,
      headers: request.headers,
      signal: request.signal,
      timeoutMs: request.timeoutMs,
      maxRetries: request.maxRetries,
    });
    return answer.value as T;
  }

  /** @internal Runs one row of the generated table with the facade's arguments. */
  async call(row: OperationRow, args: unknown[]): Promise<unknown> {
    const answer = await this.#send(this.#prepare(row, args));
    return answer.value;
  }

  /** @internal The items of a paged list, page after page. */
  pages(row: OperationRow, args: unknown[]): PageIterator<unknown> {
    const [id, , , flags] = row;
    if (!(flags & F_PAGED) || flags & F_NOT_A_LIST) {
      throw new TypeError(`${id} is not a paged list: call it once, it answers the whole list`);
    }
    const prepared = this.#prepare(row, args);
    const self = this;
    async function* walk(): AsyncGenerator<unknown> {
      let page = Number(prepared.query?.['page'] ?? 1);
      for (;;) {
        const answer = await self.#send({ ...prepared, query: { ...prepared.query, page } });
        const body = answer.value as { data?: unknown[]; meta?: { total?: number; page?: number; limit?: number; atLeast?: boolean } };
        const items = Array.isArray(body?.data) ? body.data : [];
        for (const item of items) yield item;
        const meta = body?.meta ?? {};
        const limit = Number(meta.limit ?? items.length);
        if (!items.length || items.length < limit) return;
        if (!meta.atLeast && typeof meta.total === 'number' && page * limit >= meta.total) return;
        page += 1;
      }
    }
    const iterator = walk() as AsyncGenerator<unknown> & { toArray(): Promise<unknown[]> };
    iterator.toArray = async () => {
      const all: unknown[] = [];
      for await (const item of iterator) all.push(item);
      return all;
    };
    return iterator;
  }

  #prepare(row: OperationRow, args: unknown[]): Send {
    const [id, method, template, flags] = row;
    const names = pathParameters(template);
    let path = template;
    names.forEach((name, i) => {
      const value = args[i];
      if (value === undefined || value === null || value === '') {
        throw new TypeError(`${id}: path parameter "${name}" is missing`);
      }
      path = path.replace(`{${name}}`, encodeURIComponent(String(value)));
    });
    const rest = args.slice(names.length);
    const hasBody = (flags & (F_JSON | F_MULTIPART)) !== 0;
    const body = hasBody ? rest[0] : undefined;
    // (body, options), (query, options) or (options): as the facade's signature says.
    const takesQuery = !hasBody && (flags & F_QUERY) !== 0;
    const options = ((hasBody || takesQuery ? rest[1] : rest[0]) ?? {}) as RawRequest;
    const query = (hasBody ? options.query : takesQuery ? rest[0] : undefined) as Record<string, unknown> | undefined;
    return {
      operation: id,
      method: method.toUpperCase(),
      path,
      query,
      ...(flags & F_MULTIPART
        ? { form: body === undefined ? undefined : toFormData(body as Record<string, unknown>) }
        : body === undefined
          ? {}
          : { json: body }),
      idempotencyKey: options.idempotencyKey,
      headers: options.headers,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries,
    };
  }

  async #send(send: Send): Promise<Answer> {
    const url = `${this.#base}${send.path}${queryString(send.query)}`;
    const headers: Record<string, string> = { ...this.#options.headers, ...send.headers };
    const token = typeof this.#options.token === 'function' ? await this.#options.token() : this.#options.token;
    if (token) headers['authorization'] = `Bearer ${token}`;
    let body: string | FormData | undefined;
    if (send.form) body = send.form;
    else if (send.json !== undefined) {
      body = JSON.stringify(send.json);
      headers['content-type'] = 'application/json';
    }
    // A POST may be sent again only with a key: the server then answers it as the first time.
    let key = send.idempotencyKey === false ? undefined : send.idempotencyKey;
    const given = Object.keys(headers).find((name) => name.toLowerCase() === 'idempotency-key');
    if (given) key = headers[given];
    else if (key === undefined && send.method === 'POST' && send.idempotencyKey !== false) key = randomKey();
    if (key && !given) headers['idempotency-key'] = key;

    const maxRetries = send.maxRetries ?? this.#options.maxRetries;
    const timeoutMs = send.timeoutMs ?? this.#options.timeoutMs;
    const safe = IDEMPOTENT.has(send.method) || !!key;

    for (let attempt = 0; ; attempt++) {
      const backoff = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onAbort = () => controller.abort(send.signal!.reason);
      if (send.signal?.aborted) {
        clearTimeout(timer);
        throw send.signal.reason;
      }
      send.signal?.addEventListener('abort', onAbort, { once: true });
      const done = () => {
        clearTimeout(timer);
        send.signal?.removeEventListener('abort', onAbort);
      };

      let response: Response;
      try {
        response = await this.#fetch(url, { method: send.method, headers, body, signal: controller.signal });
      } catch (error) {
        done();
        if (send.signal?.aborted) throw send.signal.reason;
        // No answer: sent again only if the server may receive it twice.
        if (safe && attempt < maxRetries) {
          await sleep(backoff, send.signal);
          continue;
        }
        throw new InfinovaeConnectionError(send.operation, error, timedOut);
      }

      const rate = rateLimitOf(response.headers);
      if (rate) this.#rateLimit = rate;
      this.#options.onResponse?.({
        operation: send.operation,
        method: send.method,
        url,
        status: response.status,
        attempt,
        headers: response.headers,
      });

      try {
        if (response.ok) return await this.#read(response, done);
        const error = await this.#error(send.operation, response, rate);
        done();
        // A 429 is refused before anything runs: always safe to send again.
        const retryable = response.status === 429 || (response.status === 503 && safe);
        if (retryable && attempt < maxRetries) {
          const wait = error.retryAfter !== undefined ? error.retryAfter * 1000 : backoff;
          if (wait <= this.#options.maxRetryAfterSeconds * 1000) {
            await sleep(wait, send.signal);
            continue;
          }
        }
        throw error;
      } catch (error) {
        done();
        if (error instanceof InfinovaeError) throw error;
        if (send.signal?.aborted) throw send.signal.reason;
        // The body broke off or timed out while being read.
        if (safe && attempt < maxRetries) {
          await sleep(backoff, send.signal);
          continue;
        }
        throw new InfinovaeConnectionError(send.operation, error, timedOut);
      }
    }
  }

  async #read(response: Response, done: () => void): Promise<Answer> {
    const type = response.headers.get('content-type');
    if (response.status === 204 || response.status === 205 || response.headers.get('content-length') === '0') {
      done();
      return { response, value: undefined };
    }
    if (isJson(type) || !type) {
      const text = await response.text();
      done();
      if (!text) return { response, value: undefined };
      if (!type) {
        try {
          return { response, value: JSON.parse(text) };
        } catch {
          return { response, value: text };
        }
      }
      return { response, value: JSON.parse(text) };
    }
    // A file: left unread, for the caller to stream or buffer.
    done();
    const file: FileResponse = fileResponse(response);
    return { response, value: file };
  }

  async #error(operation: string, response: Response, rate: RateLimit | undefined): Promise<InfinovaeError> {
    let text = '';
    try {
      text = await response.text();
    } catch {
      // Nothing more to say than the status.
    }
    let problem: Partial<Problem> | undefined;
    try {
      const parsed = text ? (JSON.parse(text) as unknown) : undefined;
      if (parsed && typeof parsed === 'object') problem = parsed as Partial<Problem>;
    } catch {
      // Not JSON: a proxy's page.
    }
    const retryAfter = retryAfterSeconds(response.headers.get('retry-after'));
    return new InfinovaeError({
      status: response.status,
      code: typeof problem?.code === 'string' ? problem.code : `http.${response.status}`,
      ...(typeof problem?.title === 'string' ? { title: problem.title } : {}),
      ...(typeof problem?.detail === 'string' ? { detail: problem.detail } : {}),
      ...(Array.isArray(problem?.errors) ? { errors: problem.errors } : {}),
      ...(response.headers.get('x-request-id') ? { requestId: response.headers.get('x-request-id')! } : {}),
      ...(retryAfter !== undefined ? { retryAfter } : {}),
      ...(rate ? { rateLimit: rate } : {}),
      operation,
      ...(problem ? { body: problem as Problem } : text ? { body: text } : {}),
    });
  }
}

/**
 * The Infinovae API client.
 *
 * ```ts
 * const infinovae = new Infinovae({ baseUrl: 'https://erp.example.com', token: process.env.INFINOVAE_TOKEN });
 * const { data } = await infinovae.invoice.list({ status: 'validated' });
 * ```
 */
export class Infinovae extends Client {}

// Each namespace (`client.invoice`) is a getter, built on first use.
for (const top of Object.keys(namespaces)) {
  Object.defineProperty(Infinovae.prototype, top, {
    configurable: true,
    enumerable: false,
    get(this: Client) {
      return this.namespace(top);
    },
  });
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface Infinovae extends InfinovaeApi {}
