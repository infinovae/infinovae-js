/**
 * Checking that a webhook delivery comes from Infinovae.
 *
 * Each delivery is a POST whose `x-infinovae-signature` is `v1=` and the
 * HMAC-SHA256, in lowercase hex, of `<x-infinovae-timestamp>.<raw body>`
 * keyed with the webhook's secret. Web Crypto only: it runs in Node, Deno,
 * Bun, Cloudflare Workers and browsers alike.
 */
import { WebhookVerificationError } from './errors.js';

/** The body of a delivery. */
export interface WebhookPayload<Data = Record<string, unknown>, Record_ = unknown> {
  /** The delivery's id: the same as `x-infinovae-delivery`. */
  id: string;
  /** The event, as `invoice.validated`. */
  event: string;
  /** The entity where it happened. */
  entity: string;
  /** When it happened (ISO 8601, UTC). */
  occurredAt: string;
  /** The account that caused it, empty for a scheduled task. */
  actor: string;
  /** What the event says of itself. */
  data: Data;
  /** The record concerned, read with the webhook owner's rights, or `null`. */
  record: Record_ | null;
}

export interface VerifiedWebhook<Data = Record<string, unknown>, Record_ = unknown> {
  /** `x-infinovae-event`. */
  event: string;
  /** `x-infinovae-delivery`: keep the ones processed, and do not process one twice. */
  delivery: string;
  /** `x-infinovae-timestamp`, in seconds since the epoch. */
  timestamp: number;
  payload: WebhookPayload<Data, Record_>;
}

export type WebhookHeaders =
  | Headers
  | Record<string, string | string[] | undefined>
  | Iterable<[string, string]>;

export interface VerifyWebhookInput {
  /** The body exactly as it arrived, before any JSON parsing. */
  rawBody: string | Uint8Array | ArrayBuffer;
  /** The request's headers; their names in any case. */
  headers: WebhookHeaders;
  /** The webhook's signing secret. */
  secret: string;
  /** How far the timestamp may be from now, in seconds. Default 300. */
  toleranceSeconds?: number;
  /** Now, in seconds or as a `Date` (tests). */
  now?: number | Date;
}

function header(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.get(name) ?? undefined;
  const entries: Iterable<[string, unknown]> =
    Symbol.iterator in (headers as object)
      ? (headers as Iterable<[string, string]>)
      : Object.entries(headers as Record<string, unknown>);
  for (const [key, value] of entries) {
    if (key.toLowerCase() !== name) continue;
    if (Array.isArray(value)) return value.length ? String(value[0]) : undefined;
    return value === undefined ? undefined : String(value);
  }
  return undefined;
}

const encoder = new TextEncoder();

function bytesOf(body: string | Uint8Array | ArrayBuffer): Uint8Array {
  if (typeof body === 'string') return encoder.encode(body);
  if (body instanceof Uint8Array) return body;
  return new Uint8Array(body);
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function subtle(): SubtleCrypto {
  const crypto = (globalThis as { crypto?: Crypto }).crypto;
  if (!crypto?.subtle) throw new Error('Web Crypto (globalThis.crypto.subtle) is not available');
  return crypto.subtle;
}

/**
 * The signature Infinovae puts on a delivery: `v1=<hex>`. For tests, and
 * for sending deliveries to oneself.
 */
export async function signWebhook(secret: string, timestamp: string | number, rawBody: string | Uint8Array | ArrayBuffer): Promise<string> {
  const key = await subtle().importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = new Uint8Array(await subtle().sign('HMAC', key, signedContent(String(timestamp), bytesOf(rawBody))));
  return `v1=${[...signed].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function signedContent(timestamp: string, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const prefix = encoder.encode(`${timestamp}.`);
  const content = new Uint8Array(prefix.length + body.length);
  content.set(prefix, 0);
  content.set(body, prefix.length);
  return content;
}

/**
 * Checks a delivery and returns what it says, or throws a
 * `WebhookVerificationError` (answer `401` then).
 *
 * The signature is compared in constant time (`crypto.subtle.verify`), and a
 * timestamp more than `toleranceSeconds` away from now is refused, so an
 * intercepted delivery cannot be replayed later.
 */
export async function verifyWebhook<Data = Record<string, unknown>, Record_ = unknown>(
  input: VerifyWebhookInput,
): Promise<VerifiedWebhook<Data, Record_>> {
  const { secret, toleranceSeconds = 300 } = input;
  if (!secret) throw new TypeError('verifyWebhook needs the webhook secret');
  const timestamp = header(input.headers, 'x-infinovae-timestamp');
  const signature = header(input.headers, 'x-infinovae-signature');
  const event = header(input.headers, 'x-infinovae-event');
  const delivery = header(input.headers, 'x-infinovae-delivery');
  if (!timestamp || !signature) {
    throw new WebhookVerificationError('missing_header', 'x-infinovae-timestamp or x-infinovae-signature missing');
  }
  if (!/^\d{1,12}$/.test(timestamp)) {
    throw new WebhookVerificationError('bad_timestamp', 'x-infinovae-timestamp is not a number of seconds');
  }
  const now =
    input.now === undefined
      ? Date.now() / 1000
      : input.now instanceof Date
        ? input.now.getTime() / 1000
        : input.now;
  if (Math.abs(now - Number(timestamp)) > toleranceSeconds) {
    throw new WebhookVerificationError(
      'timestamp_out_of_tolerance',
      `x-infinovae-timestamp is more than ${toleranceSeconds} seconds away from now`,
    );
  }

  const body = bytesOf(input.rawBody);
  const key = await subtle().importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const content = signedContent(timestamp, body);
  // `v1=<hex>`; several, comma-separated, should a later version add its own.
  let valid = false;
  for (const part of signature.split(',')) {
    const [scheme, value] = part.trim().split('=', 2);
    if (scheme !== 'v1' || !value) continue;
    const given = hexToBytes(value);
    if (given && (await subtle().verify('HMAC', key, given, content))) valid = true;
  }
  if (!valid) throw new WebhookVerificationError('bad_signature', 'the signature does not match');

  let payload: WebhookPayload<Data, Record_>;
  try {
    payload = JSON.parse(new TextDecoder().decode(body)) as WebhookPayload<Data, Record_>;
  } catch {
    throw new WebhookVerificationError('bad_payload', 'the body is not JSON');
  }
  return {
    event: event ?? payload.event,
    delivery: delivery ?? payload.id,
    timestamp: Number(timestamp),
    payload,
  };
}
