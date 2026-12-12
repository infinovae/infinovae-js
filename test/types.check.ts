/**
 * Type-level checks of the facade: compiled by `pnpm typecheck`, never run.
 */
import { Infinovae, type FileResponse } from '../src/index.js';

declare const client: Infinovae;

export async function checks(): Promise<void> {
  const list = await client.invoice.list({ status: 'validated', page: 2 });
  const total: number = list.meta.total;
  const ref: string = list.data[0]!.ref;
  void total;
  void ref;

  const validated = await client.invoice.validate('id', { version: 3 });
  const id: string = validated.data.id;
  void id;

  // @ts-expect-error the body requires `version`
  await client.invoice.validate('id', {});
  // @ts-expect-error unknown query parameter
  await client.invoice.list({ nope: true });

  const pdf: FileResponse = await client.quote.pdf.get('id');
  void pdf;

  for await (const invoice of client.invoice.listAll({ status: 'validated' })) {
    const label: string = invoice.ref;
    void label;
  }

  await client.invoice.attachments.create('id', { file: new Blob(['x']) });
  await client.invoice.attachments.create('id', { file: { data: new Uint8Array([1]), filename: 'a.pdf' } });

  // Sub-resources, a numeric segment, a callable namespace, an empty answer.
  await client.thirdparty.contacts.list({ search: 'x' });
  await client.twofactor.users['2fa'].get('user');
  await client.invoice.importLines.columns.get();
  const deleted: void = await client.alerts.destinations.delete('id');
  void deleted;
}

export async function callable(): Promise<void> {
  await client.invoice.importLines({ rows: [] } as never);
}
