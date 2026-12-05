# @idp/inventory-demo

The Phase 3 exit demo: a client service wired with `@idp/iam-sdk` —
**login + enforced claims with config only, zero bespoke auth code**.

## What this service is

A tiny inventory API (products / reports / team) where every IAM decision
lives in exactly two places:

1. **`src/app.config.ts`** — the connection facts (issuer, client
   credentials, resource indicator, broker keys).
2. **`@RequireClaim(...)` decorators** — the authorization on each route.

Everything else — PKCE, the `prompt=consent` quirk for offline_access,
token exchange, strict-rotation refresh, JWKS verification, dot-boundary
claim matching, the session deny-cache, catalog publishing — is the SDK's.

## Routes

| Route | `@RequireClaim` (bare) | Notes |
| --- | --- | --- |
| `GET /api/auth/login` | — (`@Public`) | 302 → IdP `/oidc/auth` (PKCE + resource + auto consent) |
| `GET /api/auth/callback` | — (`@Public`) | code → tokens (PKCE verified server-side) |
| `POST /api/auth/refresh` | — (`@Public`) | strict-rotation refresh |
| `GET /api/auth/me` | any valid token | identity + claims[] + sid |
| `GET /api/products` | `products/list` | |
| `POST /api/products` | `products/create` | |
| `DELETE /api/products/:sku` | `products/delete` | |
| `GET /api/reports/view` | `reports/view` | |
| `GET /api/reports/export` | `reports/export` | claims-lifecycle demo target |
| `GET /api/team/roster` | `team/roster` | |

Claims are written **bare** (`controller/action`) — this service never names
its own namespace. The IdP prefixes each one with the service name from the
verified client row (`inventory.products.list`), which is also what the
token's `claims[]` contains and what the guard matches against.

Token storage is an in-memory Map keyed by `state` — demo grade; a real
service persists PKCE verifier + tokens against its own session.

## Running

```bash
# from the repo root — turbo builds SDK → IdP → demo
npm run build
npm run start:prod -w @idp/idp-api     # IdP on :3000 (needs .env + seeded dev.db)
npm run start -w @idp/inventory-demo   # demo on :4000
```

At boot the demo publishes its claim catalog to the IdP (new keys land
`pending`); an admin approves them via
`POST /api/claims/catalog/:key/approve`. Then log in through
`http://localhost:4000/api/auth/login`.

## Tests

```bash
npm run test:e2e -w @idp/inventory-demo   # or: cd apps/inventory-demo && npm run test:e2e
```

Boots the **compiled** IdP (via `test/idp-app.factory.ts`, resolved through the
`@idp/idp-api` workspace link and reproducing `main.ts`'s oidc-provider mount +
prefix excludes) and the compiled demo in one process, wired by
`test/bridge.driver.ts` (the demo's broker driver — IdP outbound events reach
the demo's deny-cache, demo outbound events reach the IdP's consumer). Ten
scenarios: bare catalog scan → IdP-prefixed, grantable entries (no approval
queue), the full login round-trip, claims enforcement, the revoke/refresh
lifecycle, session-revocation kill via deny-cache, and back-channel logout.

The suite needs fresh `@idp/idp-api/dist`, `@idp/iam-sdk/dist` and `../dist`.
Prefer `npm run test:e2e` from the repo root — turbo builds those first via
`dependsOn`. Running the suite in this package directly requires a prior
`npm run build`.
