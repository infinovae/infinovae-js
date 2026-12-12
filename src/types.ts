/**
 * The types the generated facade is written with: what an operation takes
 * (path parameters, query, body, options) and what it answers.
 */
import type { FileResponse } from './files.js';

export type { FileResponse };

/** A value put in the path: a record's id, a key, a year. */
export type PathParam = string | number;

/** Options any call accepts. */
export interface RequestOptions<Query = never> {
  /** The query string, for an operation that takes a body as well. */
  query?: [Query] extends [never] ? never : Query;
  /**
   * The operation's `Idempotency-Key` (8 to 100 letters, digits, `-` or `_`).
   * A POST gets one of its own unless given; pass `false` to send none.
   */
  idempotencyKey?: string | false;
  /** More headers for this call. */
  headers?: Record<string, string>;
  /** Cancels the call. */
  signal?: AbortSignal;
  /** This call's timeout in milliseconds, instead of the client's. */
  timeoutMs?: number;
  /** This call's retries, instead of the client's. */
  maxRetries?: number;
}

type Content<T> = T extends { content: infer C } ? C : never;

/** The query string an operation takes. */
export type QueryOf<O> = O extends { parameters: { query?: infer Q } }
  ? [NonNullable<Q>] extends [never]
    ? never
    : NonNullable<Q>
  : never;

/** The JSON body an operation takes. */
export type JsonBody<O> = O extends { requestBody?: infer B }
  ? Content<NonNullable<B>> extends { 'application/json': infer J }
    ? J
    : never
  : never;

/**
 * The form an upload takes: its fields, a file being a `Blob` (a `File`),
 * a `Uint8Array` (a Node `Buffer`) or a `NamedBlob`.
 */
export type MultipartBody<O> = O extends { requestBody?: infer B }
  ? Content<NonNullable<B>> extends { 'multipart/form-data': infer M }
    ? { [K in keyof M]: M[K] extends Blob | Uint8Array ? M[K] | NamedBlob : M[K] }
    : never
  : never;

/** A file with the name it is sent under. */
export interface NamedBlob {
  data: Blob | Uint8Array;
  filename: string;
  /** Its media type, when `data` does not say it. */
  type?: string;
}

/** The JSON an operation answers with a given status. */
export type JsonResult<O, Status extends number> = O extends { responses: infer R }
  ? Status extends keyof R
    ? Content<R[Status]> extends { 'application/json': infer J }
      ? J
      : unknown
    : unknown
  : unknown;

/** One item of a paged list. */
export type ListItem<O> = JsonResult<O, 200> extends { data: Array<infer I> } ? I : never;

/** The pages of a list, item by item: `for await (const invoice of client.invoice.listAll())`. */
export interface PageIterator<T> extends AsyncIterableIterator<T> {
  /** Every item in an array. Mind long lists: prefer `for await`. */
  toArray(): Promise<T[]>;
}

/** The rate a token is held to, as the last answer said it. */
export interface RateLimit {
  /** Calls allowed per minute. */
  limit: number;
  /** Calls left in the current minute. */
  remaining: number;
  /** Seconds until the count starts again. */
  reset: number;
}
