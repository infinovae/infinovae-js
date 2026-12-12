import type { RateLimit } from './types.js';

/** One field a request got wrong (`request.validation_failed`). */
export interface FieldError {
  path: string;
  code: string;
  message: string;
}

/** An `application/problem+json` document (RFC 9457), as Infinovae answers a refusal. */
export interface Problem {
  type: string;
  title: string;
  status: number;
  code: string;
  detail?: string;
  errors?: FieldError[];
}

/**
 * A call Infinovae refused: the HTTP status and the problem's stable `code`
 * (`invoice.not_found`, `conflict.stale_version`). `detail` is the variable
 * part (a permission, a field), never a sentence to show.
 */
export class InfinovaeError extends Error {
  override readonly name = 'InfinovaeError';
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly errors: FieldError[];
  /** The server's request id, when it sends one (`x-request-id`). */
  readonly requestId: string | undefined;
  /** Seconds to wait before asking again (`Retry-After`), on a 429 or a 503. */
  readonly retryAfter: number | undefined;
  /** The token's rate, when the answer said it. */
  readonly rateLimit: RateLimit | undefined;
  /** The operation called, as `invoice.validate`, or `METHOD /path` for a raw request. */
  readonly operation: string;
  /** The whole problem document, or the text answered if it was none. */
  readonly body: Problem | string | undefined;

  constructor(init: {
    status: number;
    code: string;
    title?: string;
    detail?: string;
    errors?: FieldError[];
    requestId?: string;
    retryAfter?: number;
    rateLimit?: RateLimit;
    operation: string;
    body?: Problem | string;
  }) {
    super(`${init.operation}: ${init.status} ${init.code}${init.detail ? ` (${init.detail})` : ''}`);
    this.status = init.status;
    this.code = init.code;
    this.title = init.title ?? init.code;
    this.detail = init.detail;
    this.errors = init.errors ?? [];
    this.requestId = init.requestId;
    this.retryAfter = init.retryAfter;
    this.rateLimit = init.rateLimit;
    this.operation = init.operation;
    this.body = init.body;
  }

  /** 404: the record does not exist, or the token cannot see it. */
  isNotFound(): boolean {
    return this.status === 404;
  }
  /** 409: a stale version, a duplicate value, a record in the wrong state. */
  isConflict(): boolean {
    return this.status === 409;
  }
  /** 429: too many calls; see `retryAfter`. */
  isRateLimited(): boolean {
    return this.status === 429;
  }
  /** 400 with field errors (`request.validation_failed`); see `errors`. */
  isValidation(): boolean {
    return this.status === 400 && (this.code === 'request.validation_failed' || this.errors.length > 0);
  }
  /** 401: the token is unknown, expired or revoked. */
  isUnauthorized(): boolean {
    return this.status === 401;
  }
  /** 403: the token lacks the permission (`detail` names it), or the module is off. */
  isForbidden(): boolean {
    return this.status === 403;
  }
}

/** No answer at all: the network failed, or the call timed out. */
export class InfinovaeConnectionError extends Error {
  override readonly name = 'InfinovaeConnectionError';
  readonly operation: string;
  readonly timedOut: boolean;
  constructor(operation: string, cause: unknown, timedOut: boolean) {
    super(
      `${operation}: ${timedOut ? 'timed out' : `connection failed${cause instanceof Error ? ` (${cause.message})` : ''}`}`,
      { cause },
    );
    this.operation = operation;
    this.timedOut = timedOut;
  }
}

/** Why a webhook delivery was refused. */
export type WebhookVerificationCode =
  | 'missing_header'
  | 'bad_timestamp'
  | 'timestamp_out_of_tolerance'
  | 'bad_signature'
  | 'bad_payload';

/** A webhook delivery that is not from Infinovae, was altered, or comes too late. Answer 401. */
export class WebhookVerificationError extends Error {
  override readonly name = 'WebhookVerificationError';
  readonly code: WebhookVerificationCode;
  constructor(code: WebhookVerificationCode, message: string) {
    super(message);
    this.code = code;
  }
}
