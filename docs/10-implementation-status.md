# 10 — Implementation Status (Phase 0 + Phase 1)

Status as of 2026-11-28. Branch `dev`. **Phase 1 core complete and fully E2E-verified** — including refresh-token rotation with reuse detection (family revocation).

## What is implemented

| Area | Files | State |
| --- | --- | --- |
| Prisma schema (users, credentials, catalog, grants, OIDC clients, sessions) | `prisma/schema.prisma` | ✅ pushed to SQLite dev db |
| Configs (oidc, redis, ldap) with Joi validation | `src/common/config/configs/*.config.ts` | ✅ |
| oidc-provider 9.15.1 wiring: JWT access tokens (ES256), resource indicators, strict rotation, login-only interaction policy, PKCE required | `src/common/libs/oidc/` | ✅ |
| Adapters: in-memory runtime adapter + Prisma-backed client adapter (clients from `OidcClient` table) | `src/common/libs/oidc/adapters/` | ✅ |
| Identity resolver (local-first, AD fallback), AD source via ldapts (LDAPS, UPN bind) + dev-mode fixture, local source (argon2id + lockout) | `src/modules/identity/` | ✅ |
| Single login page (plain HTML, dark-mode aware) incl. forced must-change-password step | `src/modules/identity/controllers/login-interaction.controller.ts` | ✅ |
| Claims: catalog tree, grants (3 levels), JWT `claims[]` filtered to resource namespace, `hasClaim` dot-boundary matcher | `src/modules/claims/`, `src/common/utils/claims.ts` | ✅ |
| Session registry (who's online, revoke) wired to provider session destruction | `src/modules/session/` | ✅ |
| Admin API: users CRUD, claims/grants, sessions (+ Swagger at `/api`) | controllers | ✅ |
| Seed: bootstrap admin, demo-service client, inventory catalog, admin grant | `prisma/seed.ts` | ✅ |
| Dev compose (Redis, RabbitMQ, Samba AD DC) + JWKS generator | `compose.dev.yml`, `scripts/generate-jwks.mjs` | ✅ |
| E2E driver (full OIDC round-trip in Node, no browser) | `scripts/e2e-login-flow.mjs` | ✅ |
| Tests: e2e spec (5 passing) | `test/app.e2e-spec.ts` | ✅ `npm run test:e2e` |

## Verified end-to-end (`node scripts/e2e-login-flow.mjs`)

1. `/oidc/auth` (auth-code + PKCE + resource) → 303 to `/interaction/:uid` ✅
2. Login page renders ✅
3. POST credentials (admin local user, argon2id) → interaction finished ✅
4. Resume → callback with `code`, `state` round-trips ✅
5. Code exchange (client_secret_basic) → 200 ✅
6. **JWT access token verified**: `aud` = `http://localhost:3000/rs/inventory`, `claims: ["inventory"]` (service-level grant travels raw), `sid` present, `sub` = canonical user UUID, `iss` correct ✅
7. **Refresh lifecycle verified** (request carries `prompt=consent` + `offline_access`):
   - 8a. rotation — every refresh returns a new token ✅
   - 8b. refreshed JWT still carries `claims[]` ✅
   - 8c. replaying the consumed refresh token → 400 ✅
   - 8d. replay **revokes the family** — the rotated successor token is also dead ✅
8. Wrong password → error re-render (no 500) ✅
9. Unit-verified: `hasClaim` dot-boundary matching (`inventory` ≠ `inventory2`) ✅

## Resolved: refresh tokens (was the Phase 1 open issue)

Root cause was a three-way spec interaction, not the grant construction:

1. oidc-provider **drops `offline_access` from the requested scope** unless the request carries `prompt=consent` (`lib/actions/authorization/scopes.js:33`) — so it never even reached the login interaction.
2. The provider **rejects `prompt=consent`** (`unsupported prompt value requested`) when no consent prompt is registered in the interaction policy — and we had removed it.
3. `shouldIssueRefreshToken` (default) requires `offline_access` in the code's combined scope.

**Fix:** keep the consent prompt registered but with **zero checks** (`policy.add(new Prompt({ name: 'consent', requestable: true }))`). It is then always resolved by the `consent: { grantId }` result our `finishLogin()` submits alongside `login` — the end-user never sees a consent page, but `prompt=consent` stays a legal (and, for `offline_access`, required) request parameter. Relying services must send `prompt=consent` when they want a refresh token; the SDK (Phase 3) will do this automatically.

Also confirmed along the way: `params.scope` in the interaction is a plain string (the `Set`-handling in `finishLogin` is defensive), and code scope = OIDC bucket ∪ resource bucket, both intersected with the requested scope.

Still unimplemented (planned, by design, later phases): Redis adapter (in-memory runtime adapter is dev-only), RabbitMQ broker consumers/publisher, admin claims guard (`idp.admin.*`), rate limiting on the login page, AD-group→claim mapping rules, back-channel logout registration, audit log.

## How to run (dev)

```bash
npm install
cp .env.example .env                      # IDENTITY_DEV_MODE=true → fixture AD user jdoe
node scripts/generate-jwks.mjs            # writes jwks.json (git-ignored)
npx prisma db push --accept-data-loss     # creates dev.db (SQLite)
npx tsx prisma/seed.ts                    # admin/admin-password-123 + demo client + catalog
npm run build && node dist/main.js        # or: npm run dev
node scripts/e2e-login-flow.mjs           # full OIDC round-trip check
```

Admin API: `http://localhost:3000/api` (Swagger UI in dev). Discovery: `http://localhost:3000/oidc/.well-known/openid-configuration`.

## Key gotchas discovered (for future contributors)

1. **`exclude` patterns for `setGlobalPrefix`** use path-to-regexp: `interaction/:uid` works, `interaction/{_uid}` is treated as a literal and silently never matches.
2. **`params.scope` in oidc-provider v9 is a `Set`**, not a string — `addOIDCScope` accepts Sets, but join before logging/branching.
3. **Removing the consent prompt** means the login interaction must itself create and save the Grant with the requested scopes (`finishLogin`), or authorization fails with `access_denied — no scope was granted`.
4. **vitest + package.json `imports` aliases**: Vite resolves `#modules/*` → `./dist/*` (compiled), while relative imports hit `./src` — two module graphs, DI token mismatches. Fix: explicit `resolve.alias` to `src` in `vitest.config.e2e.ts`. Production (`node dist/main`) is unaffected.
5. **Interaction cookies are path-scoped** to the `interactions.url` destination — login routes must live at exactly `/interaction/:uid` (excluded from the global `api` prefix).
6. SQLite (dev) has no scalar lists — `redirectUris`/`clientIds` are JSON-encoded strings; parse at the edges.
7. The provider is a **Koa app** in v9; mounting into Express goes through `provider.callback()` (a Node req/res handler) with the `/oidc` prefix stripped from `req.url` before it (see `main.ts`).
8. **`offline_access` needs `prompt=consent`, and `prompt=consent` needs a registered consent prompt** — removing the consent prompt from the interaction policy silently disables refresh tokens. Keep a zero-checks consent prompt and resolve it via the `consent: { grantId }` interaction result (see factory + `finishLogin`).

## Sandbox verification summary

- `npm run build` → 0 errors
- `npm run lint` → 0 errors (2 pre-existing warnings in template's `get-many-reply.ts`)
- `npm run test:e2e` → 5/5 passed
- `scripts/e2e-login-flow.mjs` → **all 17 assertions passed**, including the full refresh lifecycle (rotation, replay rejection, family revocation)
