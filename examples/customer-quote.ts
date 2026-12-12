/**
 * Creates a customer, then a quote for it with one line, and validates it.
 *
 *   INFINOVAE_URL=https://erp.example.com INFINOVAE_TOKEN=inv_… node examples/customer-quote.ts
 *
 * Writes to the installation: use a test one.
 */
import { Infinovae, InfinovaeError, Money, SCALE, toMinor } from '@infinovae/sdk';

const infinovae = new Infinovae({
  baseUrl: process.env['INFINOVAE_URL']!,
  token: process.env['INFINOVAE_TOKEN']!,
});

try {
  // Every POST carries an Idempotency-Key of its own: retried after a lost
  // answer, it is not created twice.
  const { data: customer } = await infinovae.thirdparty.customers.create({
    name: 'Atelier Dupont',
    type: 'company',
    isCustomer: true,
    emails: ['contact@atelier-dupont.example'],
  });

  const { data: quote } = await infinovae.quote.create({
    customer: customer.id,
    lines: [
      {
        kind: 'item',
        label: 'Website design',
        // Quantities at scale 3, unit prices at scale 5: integers, never floats.
        quantity: toMinor('2', SCALE.quantity),
        unitPrice: toMinor('450.00', SCALE.unitPrice),
        vatRate: 'FR-2000',
      },
    ],
  });
  console.log(`quote ${quote.ref} created`);

  // Validation needs the version read, so a change made meanwhile is not overwritten.
  const { data: validated } = await infinovae.quote.validate(quote.id, { version: quote.version });
  console.log(`quote ${validated.ref} is ${validated.status}`);
  // Amounts at scale 2, in minor units: 54000 is 540.00.
  const gross = Money.fromMinor(validated.totals.gross, SCALE.amount);
  console.log('total incl. tax:', gross.format('fr-FR', validated.currency));
} catch (error) {
  if (error instanceof InfinovaeError) {
    console.error(`refused: ${error.status} ${error.code}`, error.detail ?? '', error.errors);
    if (error.isConflict()) console.error('the record changed meanwhile, or is in the wrong state');
    process.exitCode = 1;
  } else {
    throw error;
  }
}
