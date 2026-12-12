/**
 * Against a running Infinovae, read-only: set INFINOVAE_URL and
 * INFINOVAE_TOKEN (a read-only token of a test installation). Skipped
 * otherwise. Nothing is created, changed or deleted.
 */
import { describe, expect, it } from 'vitest';
import { Infinovae, InfinovaeError } from '../src/index.js';

const url = process.env['INFINOVAE_URL'];
const token = process.env['INFINOVAE_TOKEN'];

describe.skipIf(!url || !token)('against a running Infinovae', () => {
  const client = new Infinovae({ baseUrl: url ?? 'http://unset.invalid', token: token ?? '' });

  it('answers the health check', async () => {
    await expect(client.health.get()).resolves.toBeDefined();
  });

  it('lists customers, and tells the token rate', async () => {
    const page = await client.thirdparty.customers.list({ limit: 5 });
    expect(Array.isArray(page.data)).toBe(true);
    expect(page.meta.page).toBe(1);
    expect(client.rateLimit?.limit).toBeGreaterThan(0);
  });

  it('pages through invoices', async () => {
    let seen = 0;
    for await (const invoice of client.invoice.listAll({ limit: 2 })) {
      expect(typeof invoice.id).toBe('string');
      if (++seen >= 5) break;
    }
  });

  it('refuses an unknown record with a problem document', async () => {
    const error = await client.invoice.get('000000000000000000000000').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InfinovaeError);
    expect((error as InfinovaeError).isNotFound()).toBe(true);
    expect((error as InfinovaeError).code).toMatch(/not_found$/);
  });
});
