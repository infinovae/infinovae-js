/**
 * Creates an invoice, issues it (validation gives it its number) and saves its PDF.
 *
 *   INFINOVAE_URL=https://erp.example.com INFINOVAE_TOKEN=inv_… CUSTOMER_ID=… node examples/invoice-pdf.ts
 *
 * Writes to the installation, and a validated invoice cannot be deleted: use a test one.
 */
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Infinovae, SCALE, toMinor } from '@infinovae/sdk';

const infinovae = new Infinovae({
  baseUrl: process.env['INFINOVAE_URL']!,
  token: process.env['INFINOVAE_TOKEN']!,
});

const { data: draft } = await infinovae.invoice.create({
  customer: process.env['CUSTOMER_ID']!,
  lines: [
    {
      kind: 'item',
      label: 'Maintenance, December',
      quantity: toMinor('1', SCALE.quantity),
      unitPrice: toMinor('120', SCALE.unitPrice),
      vatRate: 'FR-2000',
    },
  ],
});

const { data: invoice } = await infinovae.invoice.validate(draft.id, { version: draft.version });
console.log(`invoice ${invoice.ref} issued`);

// A file: its name from Content-Disposition, its body streamed to disk.
const pdf = await infinovae.invoice.pdf.get(invoice.id);
const name = pdf.filename ?? `${invoice.ref}.pdf`;
await pipeline(Readable.fromWeb(pdf.body! as never), createWriteStream(name));
console.log(`saved ${name} (${pdf.contentType})`);
