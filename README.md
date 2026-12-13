<p align="center"><img src="https://doc.infinovae.net/logo.svg" alt="Infinovae" width="96"></p>

# @infinovae/sdk

The JavaScript and TypeScript client for the [Infinovae](https://www.infinovae.com) REST API.

- **Every public operation, typed**: `client.invoice.list()`, `client.invoice.validate(id, body)`,
  `client.thirdparty.customers.create(body)`: more than 4,000 operations in over 120 modules, named after the
  API's `operationId`s, with their parameters, bodies and answers typed from Infinovae's public
  OpenAPI contract.
- **The tedious parts handled**: retries on `429` and `503` (honouring `Retry-After`), an
  `Idempotency-Key` on every POST, refusals as typed errors, pages walked for you, files both ways,
  exact money arithmetic, webhook signature verification.
- **No runtime dependency.** ESM and CommonJS. Node.js 20+, Deno, Bun, Cloudflare Workers and
  browsers: anything with `fetch` and Web Crypto.

```sh
npm install @infinovae/sdk
# or: pnpm add @infinovae/sdk / yarn add @infinovae/sdk / bun add @infinovae/sdk
```

## Quick start

```ts
import { Infinovae } from '@infinovae/sdk';

const infinovae = new Infinovae({
  baseUrl: 'https://erp.example.com', // your installation; /api/v1 is added
  token: process.env.INFINOVAE_TOKEN, // inv_…
});

const { data: invoices, meta } = await infinovae.invoice.list({ status: 'validated', late: true });
console.log(`${meta.total} late invoices`);

const { data: invoice } = await infinovae.invoice.validate(draft.id, { version: draft.version });
```

How the methods are named: an operation `invoice.lines.list` is `client.invoice.lines.list(...)`.
The arguments are, in order:

1. the path parameters (`id`, then any other `{param}` of the route);
2. the JSON body for an operation that takes one, otherwise the query parameters;
3. options: `{ query, idempotencyKey, headers, signal, timeoutMs, maxRetries }`, where `query` is
   for an operation that takes both a body and query parameters.

Each method's documentation shows its route and the permission the token needs
(`POST /invoices/{id}/validate` · `invoice:validate`). For anything the facade does not cover,
`client.request(method, path, { query, body })` calls any route under `/api/v1`.

## Authentication

Create a token in Infinovae under **Settings › API › New token**: choose its rights, the entities
it reaches, the addresses allowed and its calls per minute. It is shown once: copy it into your
program's configuration. See [Create and follow tokens](https://doc.infinovae.net/en/api/jetons.html)
in the guide.

```ts
new Infinovae({ baseUrl, token: 'inv_…' });
// or a function, to read it from a secret store when needed:
new Infinovae({ baseUrl, token: async () => secrets.get('infinovae') });
```

> **Never put a token in a browser page.** A token acts in its owner's name, with their rights:
> anyone who opens the page can read it from the code. Call the API from your server. The client
> refuses a token when it runs in a page (`document` defined) unless you pass
> `allowBrowser: true`, meant only for a page nobody but the token's owner can reach (an internal
> tool, a browser extension).

## Errors

A refusal throws an `InfinovaeError` built from the API's `application/problem+json` answer:

```ts
import { InfinovaeError } from '@infinovae/sdk';

try {
  await infinovae.invoice.validate(id, { version });
} catch (error) {
  if (error instanceof InfinovaeError) {
    error.status; // 409
    error.code; // 'conflict.stale_version': stable, machine-readable, what to test
    error.detail; // the variable part: a permission, a field, a value; never a sentence
    error.errors; // [{ path, code, message }] for 'request.validation_failed'
    error.retryAfter; // seconds, on a 429 or a 503
    error.rateLimit; // { limit, remaining, reset }
    error.isConflict(); // also isNotFound(), isValidation(), isRateLimited(), isForbidden(), isUnauthorized()
  }
  throw error;
}
```

No answer at all (the network failed, or the call timed out) throws an
`InfinovaeConnectionError` (`timedOut` tells which). The codes are listed in the guide:
[Error codes](https://doc.infinovae.net/en/api/erreurs.html).

## Pagination

A paged list answers `{ data, meta: { total, page, limit } }`. Beside each paged list there is a
pager, named after it with `All`, that fetches page after page as you iterate:

```ts
for await (const customer of infinovae.thirdparty.customers.listAll({ search: 'sarl' })) {
  console.log(customer.name);
}

const drafts = await infinovae.invoice.listAll({ status: 'draft' }).toArray(); // mind long lists
```

Lists the contract marks `x-list: false` are answered whole and have no pager.

## Retries and timeouts

| Answer | Retried |
|---|---|
| `429 Too Many Requests` | always: it is refused before anything runs. Waits `Retry-After` |
| `503 Service Unavailable` | when the request may be sent twice: GET, PUT, DELETE, or any request carrying an `Idempotency-Key` (every POST does) |
| no answer (network failure, timeout) | same as 503 |

Waits double from 0.5 s up to 8 s, with jitter; a `Retry-After` above `maxRetryAfterSeconds`
(default 60) is not waited for: the error is thrown with `retryAfter` set.

```ts
new Infinovae({ baseUrl, token, maxRetries: 2, timeoutMs: 60_000, maxRetryAfterSeconds: 60 });
await infinovae.invoice.list({}, { maxRetries: 0, timeoutMs: 5_000, signal: controller.signal });
```

The token's rate, as the last answer said it (`X-RateLimit-Limit`, `-Remaining`, `-Reset`), is in
`infinovae.rateLimit`. `onResponse` in the options is called on every answer, retries included, to
log or measure.

## Idempotency

Every POST is sent with an `Idempotency-Key` of its own (a random UUID), kept across retries: if
an answer is lost and the request sent again, Infinovae answers it as the first time instead of
creating the record twice. Pass your own key to make a retry safe across processes (a queue job
started again), or `false` to send none:

```ts
await infinovae.invoice.create(body, { idempotencyKey: `order-${order.id}` });
```

PUT, PATCH and DELETE take a key too when you give one. Keys are kept 7 days by the server; a
refused request is not kept, so it is tried again when re-sent.

## Money

Infinovae keeps amounts as integers in minor units at a fixed scale: amounts 2, unit prices 5,
quantities 3, rates 4 (`12.34` is `1234`). The contract marks money fields `x-money` and quantity
fields `x-quantity`; the generated documentation of those fields says their scale. The helpers
never go through a floating-point number:

```ts
import { Money, SCALE, fromMinor, toMinor } from '@infinovae/sdk';

toMinor('123.45', 2); // 12345
toMinor('0.0125', SCALE.unitPrice); // 1250
toMinor('1.005', 2); // throws: more decimals than the scale (pass { rounding: 'half-away' } to round)
fromMinor(12345, 2); // '123.45'

const total = Money.fromMinor(invoice.totals.gross, SCALE.amount);
total.add(Money.parse('0.10', 2)).toString(); // exact
total.format('fr-FR', 'EUR'); // '1 234,50 €'
```

## Files

Downloads (PDFs, exports, attachments) answer a `FileResponse`:

```ts
const pdf = await infinovae.invoice.pdf.get(invoice.id);
pdf.filename; // from Content-Disposition, e.g. 'FA2612-0001.pdf'
pdf.contentType; // 'application/pdf'
const bytes = await pdf.arrayBuffer(); // or blob(), text(), or the stream: pdf.body

// Node.js: stream it to disk
await pipeline(Readable.fromWeb(pdf.body), createWriteStream(pdf.filename ?? 'invoice.pdf'));
```

Uploads take a `Blob` or `File`, a `Uint8Array` (a Node `Buffer`), or `{ data, filename, type }`:

```ts
await infinovae.invoice.attachments.create(invoice.id, { file: new File([bytes], 'scan.pdf') });
await infinovae.invoice.attachments.create(invoice.id, {
  file: { data: await readFile('scan.pdf'), filename: 'scan.pdf', type: 'application/pdf' },
});
```

## Webhooks

Infinovae signs each delivery: `x-infinovae-signature` is `v1=` followed by the HMAC-SHA256 of
`<x-infinovae-timestamp>.<raw body>` keyed with the webhook's secret.
`verifyWebhook` checks it in constant time, refuses a timestamp more than 5 minutes away, and
returns the delivery:

```ts
import express from 'express';
import { verifyWebhook, WebhookVerificationError } from '@infinovae/sdk';

const app = express();

// express.raw, not express.json: the signature is on the exact bytes received.
app.post('/infinovae/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const { event, delivery, payload } = await verifyWebhook({
      rawBody: req.body,
      headers: req.headers,
      secret: process.env.INFINOVAE_WEBHOOK_SECRET,
      // toleranceSeconds: 300,
    });
    res.sendStatus(200); // answer fast; long work afterwards
    if (await alreadyProcessed(delivery)) return; // the same delivery may come twice
    handle(event, payload.data, payload.record);
  } catch (error) {
    if (error instanceof WebhookVerificationError) return res.sendStatus(401);
    throw error;
  }
});
```

It takes the body as a string, `Uint8Array`/`Buffer` or `ArrayBuffer`, and the headers as a
`Headers` object or a plain object in any case. See
[Verify the deliveries' signature](https://doc.infinovae.net/en/webhook/signature.html) and
[the events](https://doc.infinovae.net/en/webhook/evenements.html).

## Examples

In [`examples/`](examples): list customers; create a customer, then a quote, and validate it;
issue an invoice and save its PDF; receive webhooks with Express or Node's own HTTP server.

## Versioning

The library's version is the Infinovae version whose public contract it was generated from:
`@infinovae/sdk@0.49.0` is generated from Infinovae 0.49.0 (`CONTRACT_VERSION`). Use the version
matching your installation, or an older one: under `/api/v1` nothing a program uses is removed
without being marked `deprecated` for at least two minor versions first, and an operation's name
never changes once published. See [API versions and removals](https://doc.infinovae.net/en/api/versions.html).

The types follow the contract: new operations and fields come with new versions. Ignore fields
you do not know, and expect values you do not know in enumerations.

## Bundle size

The runtime is small (about 37 kB of hand-written code and a 360 kB table of operations, 56 kB
gzipped together); the types are large (about 4.7 MB of declarations, two files per module) but cost
nothing at run time.

## For the maintainer: publishing

Releases are staged on npm by [`.github/workflows/release.yml`](.github/workflows/release.yml)
when a tag `v<version>` is pushed, through npm trusted publishing: no token, provenance included.
A staged version goes live once a maintainer of the npm organisation `infinovae` approves it with
their security key, under **Staged Packages** on npmjs.com (or `npm stage approve <stage-id>`).

To release a new Infinovae version: `pnpm generate` against its contract, set `version` in
`package.json` to it, add a CHANGELOG entry, commit, tag `v<version>`, push the tag.

## License

[MIT](LICENSE). Infinovae itself is licensed under the AGPL; calling its API from your program does
not make your program a derivative work of it.
