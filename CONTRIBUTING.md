# Contributing

Thank you for helping. A few rules keep this library in step with Infinovae.

## The generated code is never edited by hand

Everything under `src/generated/` is written by `scripts/generate.ts` from
Infinovae's public contract (`packages/contracts/openapi.public.json` in the
Infinovae repository). A wrong type or a missing operation is fixed:

- in Infinovae, when the contract says it wrong (the route's schema); or
- in `scripts/generate.ts`, when the generation is at fault;

then generated again. A pull request changing `src/generated/` by hand is
not merged.

```sh
# with Infinovae checked out next to this repository (../infinovae):
pnpm generate
# or with a contract elsewhere:
node scripts/generate.ts path/to/openapi.public.json
INFINOVAE_CONTRACT=path/to/openapi.public.json pnpm generate
```

Generation needs Node.js 22.18 or later (it runs TypeScript directly); the
library itself runs on Node.js 20 and later.

The generated code is committed: users install from npm and never generate.

## The hand-written layer

`src/client.ts` (requests, retries, idempotency, errors, pages),
`src/files.ts`, `src/money.ts`, `src/webhook.ts`, `src/errors.ts`. It has no
runtime dependency and only uses what Node.js 20, Deno, Bun and browsers all
have (`fetch`, `FormData`, `Blob`, Web Crypto). Keep it that way.

The same layer exists in the PHP and Python libraries: a change of behaviour
here (a retry rule, a helper) is a change to make there too.

## Checks

```sh
pnpm install
pnpm typecheck   # includes test/types.check.ts: type-level tests of the facade
pnpm test        # unit tests; the integration test is skipped
pnpm build
```

The integration test runs against an Infinovae installation of your own,
read-only: give it a read-only token of a test installation.

```sh
INFINOVAE_URL=https://test.example.com INFINOVAE_TOKEN=inv_… pnpm test:integration
```

## Commits

English messages, signed off (`git commit -s`): by signing off you certify
the [Developer Certificate of Origin](https://developercertificate.org/).
