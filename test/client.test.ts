import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Infinovae,
  InfinovaeConnectionError,
  InfinovaeError,
  retryAfterSeconds,
  type FileResponse,
} from '../src/index.js';
import { json, mockFetch, problem } from './helpers.js';

const invoice = { id: 'inv1', ref: 'FA2612-0001', version: 3 };
const client = (fetch: ReturnType<typeof mockFetch>['fetch'], options: Partial<ConstructorParameters<typeof Infinovae>[0]> = {}) =>
  new Infinovae({ baseUrl: 'https://erp.example.com/', token: 'inv_secret', fetch, ...options });

afterEach(() => {
  vi.useRealTimers();
});

describe('requests', () => {
  it('sends the token, adds /api/v1 and serialises the query', async () => {
    const { fetch, calls } = mockFetch(json({ data: [], meta: { total: 0, page: 1, limit: 50 } }));
    const answer = await client(fetch).invoice.list({ status: 'validated', late: true, page: 2, search: undefined });
    expect(answer).toEqual({ data: [], meta: { total: 0, page: 1, limit: 50 } });
    expect(calls[0]!.url).toBe('https://erp.example.com/api/v1/invoices?status=validated&late=true&page=2');
    expect(calls[0]!.method).toBe('GET');
    expect(calls[0]!.headers['authorization']).toBe('Bearer inv_secret');
    expect(calls[0]!.headers['idempotency-key']).toBeUndefined();
  });

  it('keeps a base URL that already ends with /api/v1', () => {
    const { fetch } = mockFetch(json({}));
    expect(new Infinovae({ baseUrl: 'https://erp.example.com/api/v1', fetch }).baseUrl).toBe('https://erp.example.com/api/v1');
  });

  it('puts path parameters in the path, encoded, and the body as JSON', async () => {
    const { fetch, calls } = mockFetch(json({ data: invoice }));
    const answer = await client(fetch).invoice.validate('a/b c', { version: 3 });
    expect(answer.data.ref).toBe('FA2612-0001');
    expect(calls[0]!.url).toBe('https://erp.example.com/api/v1/invoices/a%2Fb%20c/validate');
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.headers['content-type']).toBe('application/json');
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ version: 3 });
  });

  it('refuses a missing path parameter', async () => {
    const { fetch } = mockFetch(json({}));
    await expect(client(fetch).invoice.validate(undefined as never, { version: 1 })).rejects.toThrow(/path parameter "id"/);
  });

  it('takes the query from the options of an operation with a body', async () => {
    const { fetch, calls } = mockFetch(json({ data: {} }, 201));
    await client(fetch).invoice.attachments.create('inv1', { file: new Blob(['x']) }, { query: { role: 'image' } });
    expect(calls[0]!.url).toBe('https://erp.example.com/api/v1/invoices/inv1/attachments?role=image');
  });

  it('asks a token function on each call', async () => {
    const { fetch, calls } = mockFetch(json({ data: [] }));
    let n = 0;
    const api = client(fetch, { token: async () => `inv_${++n}` });
    await api.health.get();
    await api.health.get();
    expect(calls.map((c) => c.headers['authorization'])).toEqual(['Bearer inv_1', 'Bearer inv_2']);
  });

  it('answers undefined on 204', async () => {
    const { fetch } = mockFetch(new Response(null, { status: 204 }));
    await expect(client(fetch).alerts.destinations.delete('d1')).resolves.toBeUndefined();
  });

  it('makes raw requests', async () => {
    const { fetch, calls } = mockFetch(json({ ok: true }));
    const answer = await client(fetch).request<{ ok: boolean }>('post', 'custom/thing', { body: { a: 1 }, query: { x: [1, 2] } });
    expect(answer.ok).toBe(true);
    expect(calls[0]!.url).toBe('https://erp.example.com/api/v1/custom/thing?x=1&x=2');
    expect(calls[0]!.headers['idempotency-key']).toBeTruthy();
  });

  it('refuses a token in a browser page unless allowed', () => {
    const { fetch } = mockFetch(json({}));
    (globalThis as { document?: unknown }).document = {};
    try {
      expect(() => client(fetch)).toThrow(/browser/);
      expect(() => client(fetch, { allowBrowser: true })).not.toThrow();
      expect(() => new Infinovae({ baseUrl: 'https://erp.example.com', fetch })).not.toThrow();
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it('reports every answer', async () => {
    const { fetch } = mockFetch(json({ data: [] }));
    const seen: number[] = [];
    await client(fetch, { onResponse: (info) => seen.push(info.status) }).health.get();
    expect(seen).toEqual([200]);
  });
});

describe('idempotency', () => {
  it('gives a POST a key of its own, kept across retries', async () => {
    const { fetch, calls } = mockFetch(problem(503, 'server.unavailable', {}, { 'retry-after': '0' }), json({ data: invoice }));
    await client(fetch).invoice.validate('inv1', { version: 3 });
    expect(calls).toHaveLength(2);
    const key = calls[0]!.headers['idempotency-key'];
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,100}$/);
    expect(calls[1]!.headers['idempotency-key']).toBe(key);
  });

  it('sends the key given, or none when told so', async () => {
    const { fetch, calls } = mockFetch(json({ data: invoice }));
    await client(fetch).invoice.validate('inv1', { version: 3 }, { idempotencyKey: 'my-key-123' });
    await client(fetch).invoice.validate('inv1', { version: 3 }, { idempotencyKey: false });
    expect(calls[0]!.headers['idempotency-key']).toBe('my-key-123');
    expect(calls[1]!.headers['idempotency-key']).toBeUndefined();
  });

  it('adds none to a PUT or a PATCH unless given', async () => {
    const { fetch, calls } = mockFetch(json({ data: {} }));
    await client(fetch).invoice.categories.update('inv1', { categories: [] } as never);
    await client(fetch).agenda.update('e1', { version: 1 } as never);
    expect(calls[0]!.headers['idempotency-key']).toBeUndefined();
    expect(calls[1]!.headers['idempotency-key']).toBeUndefined();
  });
});

describe('retries', () => {
  it('waits as long as Retry-After says on a 429', async () => {
    vi.useFakeTimers();
    const { fetch, calls } = mockFetch(
      problem(429, 'api.rate_limited', { detail: '60' }, { 'retry-after': '2', 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '2' }),
      json({ data: [] }, 200, { 'x-ratelimit-limit': '60', 'x-ratelimit-remaining': '59', 'x-ratelimit-reset': '60' }),
    );
    const api = client(fetch);
    const pending = api.health.get();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(calls).toHaveLength(2);
    expect(api.rateLimit).toEqual({ limit: 60, remaining: 59, reset: 60 });
  });

  it('retries a 429 even on a PATCH: it was refused before anything ran', async () => {
    const { fetch, calls } = mockFetch(problem(429, 'api.rate_limited', {}, { 'retry-after': '0' }), json({ data: {} }));
    await client(fetch).agenda.update('e1', { version: 1 } as never);
    expect(calls).toHaveLength(2);
  });

  it('retries a 503 on a GET with backoff, not on a PATCH without a key', async () => {
    vi.useFakeTimers();
    const get = mockFetch(problem(503, 'server.unavailable'), json({ data: [] }));
    const pending = client(get.fetch).health.get();
    await vi.advanceTimersByTimeAsync(1_000);
    await pending;
    expect(get.calls).toHaveLength(2);

    const patch = mockFetch(problem(503, 'server.unavailable'));
    await expect(client(patch.fetch).agenda.update('e1', { version: 1 } as never)).rejects.toMatchObject({ status: 503 });
    expect(patch.calls).toHaveLength(1);
  });

  it('retries a network failure when the request may be sent twice', async () => {
    const post = mockFetch(new TypeError('fetch failed'), json({ data: invoice }));
    await client(post.fetch, {}).invoice.validate('inv1', { version: 3 }, { maxRetries: 1, timeoutMs: 1000 });
    expect(post.calls).toHaveLength(2);

    const noKey = mockFetch(new TypeError('fetch failed'));
    const error = await client(noKey.fetch).invoice.validate('inv1', { version: 3 }, { idempotencyKey: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InfinovaeConnectionError);
    expect((error as InfinovaeConnectionError).timedOut).toBe(false);
    expect(noKey.calls).toHaveLength(1);
  });

  it('gives up after maxRetries and throws the last refusal', async () => {
    const { fetch, calls } = mockFetch(problem(429, 'api.rate_limited', { detail: '60' }, { 'retry-after': '0' }));
    const error = await client(fetch, { maxRetries: 2 }).health.get().catch((e: unknown) => e);
    expect(calls).toHaveLength(3);
    expect(error).toBeInstanceOf(InfinovaeError);
    expect((error as InfinovaeError).isRateLimited()).toBe(true);
    expect((error as InfinovaeError).retryAfter).toBe(0);
    expect((error as InfinovaeError).detail).toBe('60');
  });

  it('does not wait longer than maxRetryAfterSeconds', async () => {
    const { fetch, calls } = mockFetch(problem(429, 'api.rate_limited', {}, { 'retry-after': '3600' }));
    const error = await client(fetch).health.get().catch((e: unknown) => e);
    expect(calls).toHaveLength(1);
    expect((error as InfinovaeError).retryAfter).toBe(3600);
  });

  it('times out, then retries a GET', async () => {
    let n = 0;
    const fetch = vi.fn((_url: string, init: RequestInit) => {
      n += 1;
      if (n === 1) {
        return new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }
      return Promise.resolve(json({ data: [] }));
    });
    const api = new Infinovae({ baseUrl: 'https://erp.example.com', fetch, timeoutMs: 20 });
    await expect(api.health.get()).resolves.toEqual({ data: [] });
    expect(n).toBe(2);

    const never = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const error = await new Infinovae({ baseUrl: 'https://erp.example.com', fetch: never, timeoutMs: 10, maxRetries: 0 })
      .health.get()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InfinovaeConnectionError);
    expect((error as InfinovaeConnectionError).timedOut).toBe(true);
  });

  it('stops at once when the caller aborts', async () => {
    const controller = new AbortController();
    const fetch = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const pending = new Infinovae({ baseUrl: 'https://erp.example.com', fetch }).health.get({ signal: controller.signal });
    controller.abort(new Error('stop'));
    await expect(pending).rejects.toThrow('stop');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reads Retry-After as seconds or as a date', () => {
    expect(retryAfterSeconds('5')).toBe(5);
    expect(retryAfterSeconds(new Date(10_000).toUTCString(), 0)).toBe(10);
    expect(retryAfterSeconds('soon')).toBeUndefined();
    expect(retryAfterSeconds(null)).toBeUndefined();
  });
});

describe('errors', () => {
  it('parses a problem document with field errors', async () => {
    const { fetch } = mockFetch(
      problem(400, 'request.validation_failed', {
        errors: [{ path: '/version', code: 'required', message: 'must have required property version' }],
      }, { 'x-request-id': 'req-1' }),
    );
    const error = (await client(fetch).invoice.validate('inv1', { version: 3 }).catch((e: unknown) => e)) as InfinovaeError;
    expect(error).toBeInstanceOf(InfinovaeError);
    expect(error.status).toBe(400);
    expect(error.code).toBe('request.validation_failed');
    expect(error.isValidation()).toBe(true);
    expect(error.errors[0]!.path).toBe('/version');
    expect(error.requestId).toBe('req-1');
    expect(error.operation).toBe('invoice.validate');
    expect(error.message).toContain('400 request.validation_failed');
  });

  it('tells not found, conflict, forbidden and unauthorized apart', async () => {
    const cases: [number, string, keyof InfinovaeError][] = [
      [404, 'invoice.not_found', 'isNotFound'],
      [409, 'conflict.stale_version', 'isConflict'],
      [403, 'auth.forbidden', 'isForbidden'],
      [401, 'api.token_expired', 'isUnauthorized'],
    ];
    for (const [status, code, helper] of cases) {
      const { fetch } = mockFetch(problem(status, code, { detail: 'invoice:read' }));
      const error = (await client(fetch).invoice.get('x').catch((e: unknown) => e)) as InfinovaeError;
      expect(error.code).toBe(code);
      expect((error[helper] as () => boolean).call(error)).toBe(true);
      expect(error.isValidation()).toBe(false);
    }
  });

  it('copes with a refusal that is not a problem document', async () => {
    const { fetch } = mockFetch(new Response('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }));
    const error = (await client(fetch).health.get().catch((e: unknown) => e)) as InfinovaeError;
    expect(error.status).toBe(502);
    expect(error.code).toBe('http.502');
    expect(error.body).toBe('<html>Bad gateway</html>');
  });
});

describe('pagination', () => {
  const page = (n: number, items: number, total: number, limit = 2, atLeast = false) =>
    json({
      data: Array.from({ length: items }, (_, i) => ({ id: `i${(n - 1) * limit + i + 1}` })),
      meta: { total, page: n, limit, ...(atLeast ? { atLeast } : {}) },
    });

  it('walks every page and stops at the total', async () => {
    const { fetch, calls } = mockFetch(page(1, 2, 5), page(2, 2, 5), page(3, 1, 5));
    const ids: string[] = [];
    for await (const item of client(fetch).invoice.listAll({ status: 'validated', limit: 2 })) ids.push(item.id);
    expect(ids).toEqual(['i1', 'i2', 'i3', 'i4', 'i5']);
    expect(calls.map((c) => new URL(c.url).searchParams.get('page'))).toEqual(['1', '2', '3']);
    expect(new URL(calls[2]!.url).searchParams.get('status')).toBe('validated');
  });

  it('does not ask past an exact total', async () => {
    const { fetch, calls } = mockFetch(page(1, 2, 4), page(2, 2, 4));
    const all = await client(fetch).invoice.listAll().toArray();
    expect(all).toHaveLength(4);
    expect(calls).toHaveLength(2);
  });

  it('goes on while the total is only a lower bound', async () => {
    const { fetch, calls } = mockFetch(page(1, 2, 2, 2, true), page(2, 2, 2, 2, true), page(3, 0, 2, 2, true));
    const all = await client(fetch).invoice.listAll().toArray();
    expect(all).toHaveLength(4);
    expect(calls).toHaveLength(3);
  });

  it('refuses to page a list marked x-list: false', () => {
    const { fetch } = mockFetch(json({}));
    const api = client(fetch);
    expect(() => api.pages(['thirdparty.customers.export.get', 'get', '/customers/export', 8], [])).toThrow(/not a paged list/);
    expect(() => api.pages(['health.get', 'get', '/health', 0], [])).toThrow(/not a paged list/);
  });
});

describe('files', () => {
  it('sends an upload as multipart, with file names', async () => {
    const { fetch, calls } = mockFetch(json({ data: { id: 'a1' } }, 201));
    const api = client(fetch);
    await api.invoice.attachments.create('inv1', { file: new File(['%PDF'], 'scan.pdf', { type: 'application/pdf' }) });
    await api.invoice.attachments.create('inv1', { file: new Uint8Array([1, 2, 3]) });
    await api.invoice.attachments.create('inv1', { file: { data: Buffer.from('hello'), filename: 'hello.txt', type: 'text/plain' } });
    for (const call of calls) {
      expect(call.body).toBeInstanceOf(FormData);
      expect(call.headers['content-type']).toBeUndefined();
    }
    const first = (calls[0]!.body as FormData).get('file') as File;
    expect(first.name).toBe('scan.pdf');
    expect(await first.text()).toBe('%PDF');
    expect(((calls[1]!.body as FormData).get('file') as File).size).toBe(3);
    const third = (calls[2]!.body as FormData).get('file') as File;
    expect(third.name).toBe('hello.txt');
    expect(third.type).toBe('text/plain');
    expect(await third.text()).toBe('hello');
  });

  it('answers a file with its name, type and content', async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const { fetch } = mockFetch(
      new Response(pdf, {
        headers: {
          'content-type': 'application/pdf',
          'content-length': '4',
          'content-disposition': `attachment; filename="DEVIS.pdf"; filename*=UTF-8''Devis%20%C3%A9t%C3%A9.pdf`,
        },
      }),
    );
    const file: FileResponse = await client(fetch).quote.pdf.get('q1');
    expect(file.filename).toBe('Devis été.pdf');
    expect(file.contentType).toBe('application/pdf');
    expect(file.size).toBe(4);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdf);
  });

  it('answers a CSV export as a file too', async () => {
    const { fetch } = mockFetch(new Response('a;b\n1;2\n', { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename=export.csv' } }));
    const file = (await client(fetch).request('GET', '/customers/export')) as FileResponse;
    expect(file.filename).toBe('export.csv');
    expect(await file.text()).toBe('a;b\n1;2\n');
  });
});
