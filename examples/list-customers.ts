/**
 * Lists customers: one page, then every one.
 *
 *   INFINOVAE_URL=https://erp.example.com INFINOVAE_TOKEN=inv_… node examples/list-customers.ts
 */
import { Infinovae } from '@infinovae/sdk';

const infinovae = new Infinovae({
  baseUrl: process.env['INFINOVAE_URL']!,
  token: process.env['INFINOVAE_TOKEN']!,
});

// One page: `data` and `meta` ({ total, page, limit }).
const page = await infinovae.thirdparty.customers.list({ limit: 20, sort: 'name' });
console.log(`${page.meta.total} customers; the first ${page.data.length}:`);
for (const customer of page.data) console.log(`- ${customer.name}`);

// Every customer, page after page, fetched as the loop goes.
let count = 0;
for await (const customer of infinovae.thirdparty.customers.listAll({ search: 'sarl' })) {
  console.log(customer.name);
  count += 1;
}
console.log(`${count} matching "sarl"`);
console.log('rate:', infinovae.rateLimit);
