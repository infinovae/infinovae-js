import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WebhookVerificationError, signWebhook, verifyWebhook } from '../src/index.js';

const secret = 'whsec_test_8f2c';
const body = JSON.stringify({
  id: '6759a1b2c3d4e5f601234567',
  event: 'invoice.validated',
  entity: '65f000000000000000000001',
  occurredAt: '2026-12-12T10:00:00.000Z',
  actor: '65f0000000000000000000aa',
  data: { id: 'inv1', ref: 'FA2612-0001' },
  record: { id: 'inv1', ref: 'FA2612-0001', total: 12000 },
});
const timestamp = '1797069600';
// Exactly as Infinovae's `webhook.send.ts` signs: `v1=` + hex HMAC-SHA256(secret, `${timestamp}.${body}`).
const signature = `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
const headers = {
  'content-type': 'application/json',
  'x-infinovae-event': 'invoice.validated',
  'x-infinovae-delivery': '6759a1b2c3d4e5f601234567',
  'x-infinovae-timestamp': timestamp,
  'x-infinovae-signature': signature,
};
const now = Number(timestamp) + 10;

const refused = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(WebhookVerificationError);
  return (error as WebhookVerificationError).code;
};

describe('verifyWebhook', () => {
  it('accepts a delivery signed as Infinovae signs it', async () => {
    const verified = await verifyWebhook({ rawBody: body, headers, secret, now });
    expect(verified.event).toBe('invoice.validated');
    expect(verified.delivery).toBe('6759a1b2c3d4e5f601234567');
    expect(verified.timestamp).toBe(Number(timestamp));
    expect(verified.payload.data).toEqual({ id: 'inv1', ref: 'FA2612-0001' });
    expect(verified.payload.record).toMatchObject({ total: 12000 });
  });

  it('takes a Buffer, an ArrayBuffer, a Headers object and headers in any case', async () => {
    const buffer = Buffer.from(body);
    await expect(verifyWebhook({ rawBody: buffer, headers, secret, now })).resolves.toBeTruthy();
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    await expect(verifyWebhook({ rawBody: arrayBuffer, headers, secret, now })).resolves.toBeTruthy();
    await expect(verifyWebhook({ rawBody: body, headers: new Headers(headers), secret, now })).resolves.toBeTruthy();
    const shouting = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toUpperCase(), [v]]));
    await expect(verifyWebhook({ rawBody: body, headers: shouting, secret, now })).resolves.toBeTruthy();
  });

  it('matches the signature signWebhook makes', async () => {
    expect(await signWebhook(secret, timestamp, body)).toBe(signature);
  });

  it('takes a non-ASCII body byte for byte', async () => {
    const accented = JSON.stringify({ id: 'd1', event: 'customer.created', data: { name: 'Société Générale — Été' } });
    const sig = `v1=${createHmac('sha256', secret).update(`${timestamp}.${accented}`).digest('hex')}`;
    const h = { ...headers, 'x-infinovae-signature': sig };
    await expect(verifyWebhook({ rawBody: Buffer.from(accented, 'utf8'), headers: h, secret, now })).resolves.toBeTruthy();
  });

  it('refuses a delivery outside the tolerance', async () => {
    expect(await refused(verifyWebhook({ rawBody: body, headers, secret, now: Number(timestamp) + 301 }))).toBe('timestamp_out_of_tolerance');
    expect(await refused(verifyWebhook({ rawBody: body, headers, secret, now: Number(timestamp) - 301 }))).toBe('timestamp_out_of_tolerance');
    await expect(verifyWebhook({ rawBody: body, headers, secret, now: Number(timestamp) + 300 })).resolves.toBeTruthy();
    await expect(
      verifyWebhook({ rawBody: body, headers, secret, now: new Date((Number(timestamp) + 3000) * 1000), toleranceSeconds: 3600 }),
    ).resolves.toBeTruthy();
  });

  it('refuses a tampered body, a wrong secret, a replayed signature with a new timestamp', async () => {
    expect(await refused(verifyWebhook({ rawBody: body.replace('12000', '1'), headers, secret, now }))).toBe('bad_signature');
    expect(await refused(verifyWebhook({ rawBody: body, headers, secret: 'another', now }))).toBe('bad_signature');
    const moved = { ...headers, 'x-infinovae-timestamp': String(now) };
    expect(await refused(verifyWebhook({ rawBody: body, headers: moved, secret, now }))).toBe('bad_signature');
    const flipped = signature.slice(0, -1) + (signature.endsWith('0') ? '1' : '0');
    expect(await refused(verifyWebhook({ rawBody: body, headers: { ...headers, 'x-infinovae-signature': flipped }, secret, now }))).toBe('bad_signature');
    const noScheme = signature.slice(3);
    expect(await refused(verifyWebhook({ rawBody: body, headers: { ...headers, 'x-infinovae-signature': noScheme }, secret, now }))).toBe('bad_signature');
  });

  it('refuses missing or malformed headers and a body that is not JSON', async () => {
    const { ['x-infinovae-signature']: _, ...unsigned } = headers;
    void _;
    expect(await refused(verifyWebhook({ rawBody: body, headers: unsigned, secret, now }))).toBe('missing_header');
    expect(await refused(verifyWebhook({ rawBody: body, headers: { ...headers, 'x-infinovae-timestamp': '12a' }, secret, now }))).toBe('bad_timestamp');
    const text = 'not json';
    const sig = await signWebhook(secret, timestamp, text);
    expect(await refused(verifyWebhook({ rawBody: text, headers: { ...headers, 'x-infinovae-signature': sig }, secret, now }))).toBe('bad_payload');
    await expect(verifyWebhook({ rawBody: body, headers, secret: '', now })).rejects.toThrow(TypeError);
  });
});
