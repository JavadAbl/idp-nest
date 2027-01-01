# 10 — Implementation Status (Phase 0 + 1 + 2 + 3)

## 2027-01-01 claim-source update

The claim model now keeps direct user grants, direct user roles, group claim
patterns, and group role assignments independent. Token minting resolves all
four sources, applies membership and audience gates, then reduces the union.
Group claims and group roles are never copied into `Grant` or `UserRole`;
group reconciliation materializes namespace membership only.

Each claim-pattern mutation is a full `PUT` for its source. The server
validates every submitted key and removes explicit descendants covered by an
ancestor before saving. Complete leaf patterns remain leaves until the
four-source token union is reduced. Direct-grant removal edits only that
user's direct pattern; role and group contributions remain and are shown by
source in the admin user view. Role namespace ownership persists even when
its claim pattern is empty. The former bulk-claims endpoint is removed; the
admin bulk action writes each user's direct pattern independently.

Status as of 2026-11-29 (final). Branch `dev`. **Phase 4 COMPLETE incl. exit criteria** (IdP e2e 27/27, unit 45/45; SDK 28/28 incl. shared deny-list integration) — Phase 4 adds login throttling/lockout, the security audit trail, AD group→claim rules, back-channel logout (IdP push + SDK receiver) and the enriched session views (IdP e2e 25/25, SDK 23/23, demo 10/10, cross-implementation interop ✅, suites re-runnable in any order incl. the deliberately-locked state the Phase 4 suite leaves behind).

## What is implemented

| Area | Files | State |
| --- | --- | --- |
| Prisma schema (users, credentials, catalog, grants, OIDC clients, sessions, broker events) | `prisma/schema.prisma` | ✅ pushed to SQL Server |
| Configs (oidc, redis, ldap, broker) with Joi validation | `src/common/config/configs/*.config.ts` | ✅ |
| oidc-provider 9.15.1 wiring: JWT access tokens (ES256), resource indicators, strict rotation, login-only interaction policy, PKCE required | `src/common/libs/oidc/` | ✅ |
| Adapters: in-memory runtime adapter + Prisma-backed client adapter (clients from `OidcClient` table) | `src/common/libs/oidc/adapters/` | ✅ |
| Identity resolver (local-first, AD fallback), AD source via ldapts (LDAPS, UPN bind) + dev-mode fixture, local source (argon2id + lockout) | `src/modules/identity/` | ✅ |
| Single login page (plain HTML, dark-mode aware) | `src/modules/identity/controllers/login-interaction.controller.ts` | ✅ |
| Claims: catalog tree, grants (3 levels), JWT `claims[]` filtered to resource namespace, `hasClaim` dot-boundary matcher | `src/modules/claims/`, `src/common/utils/claims.ts` | ✅ |
| **Broker: HMAC-signed envelopes, memory driver (dev) + amqplib driver (prod), audit trail** | `src/common/infrastructure/broker/` | ✅ Phase 2 |
| **Broker consumer: catalog sync — bare claims prefixed by the IdP from the verified client row, with reconciliation (retires what a client stops declaring). No grants consumer, so services cannot grant** | `src/modules/claims/services/broker-consumers.service.ts` | ✅ Phase 2 |
| **Broker publishers: `iam.session.revoked` (revoke flow), `iam.user.claims.updated` (grant changes)** | session-registry / claims services | ✅ Phase 2 |
| **`session.saved` hook → Session registry rows (who's online now has database truth)** | `oidc-provider.factory.ts` `registerSessionRegistryHook` | ✅ Phase 2 |
| **AdminGuard: jose JWT verify (IdP's own ES256 keys) + `hasClaim('idp.admin.*')` + sid deny-cache via Session table** | `src/common/guards/admin.guard.ts` | ✅ Phase 2 |
| **Admin token endpoint (env-defined admin, no DB row — the console's only login)** | `admin-token.controller.ts` | ✅ (SSO login + seeded admin user removed 2026-12-07) |
| **Claim scopes: named service-namespace bundles gating client tokens (fail-closed)** | `scope` module (`/api/Scopes`), `Scope`/`ScopeService` models, `OidcClient.scopeId` | ✅ 2026-12-07 — scope-gated issuance in `claims.service.ts` + `extraTokenClaims`; console Scopes page + Clients scope picker; e2e `scopes.e2e-spec.ts` |
| **Catalog admin surface: tree (with per-entry source), manual register, retire. No approval queue — entries are grantable on arrival** | `claim-catalog.controller.ts` | ✅ Phase 2.5 |
| ~~Shared SDK: `@RequireClaim()` + `IamGuard` + `DenyCacheService`~~ | `libs/iam-sdk` — **removed**, see "Client integration surface" below | ❌ deleted |
| ~~SDK broker client / catalog scanner / OIDC client / `IamSdkModule`~~ | `libs/iam-sdk` — **removed** | ❌ deleted |
| **External client integration spec (OIDC settings + full RabbitMQ wire contract, language-agnostic)** | `docs/14-external-client-integration.md` | ✅ replaces the SDK |
| **OIDC contract pinned by e2e: issuer-root discovery, https endpoints behind TLS proxy, scope/claims in id_token, `offline_access` in the granted scope** | `test/oidc-contract.e2e-spec.ts` | ✅ |
| ~~Dummy clients (Next.js, plain fetch + jose — hr-portal + sales-portal)~~ | removed — the OIDC/broker contract is docs/14; no in-repo client app | ❌ deleted |
| **Login throttling + lockout (username@ip 5/5min → 15min lock; ip threshold 4×, NAT-friendly)** | `src/modules/security/services/login-throttle.service.ts` | ✅ Phase 4 |
| **Security audit trail (login_failed/locked/succeeded, session_revoked, backchannel_logout, group_rules_applied) + admin reader** | `src/modules/security/`, GET `/api/security/events` | ✅ Phase 4 |
| **AD groups: namespaces, roles, claims + active/disable** (groups auto-provisioned from memberOf at login and sync — like user import, no manual add; memberOf captured in `UserAdGroup`; **local manual groups** with a ` (local)` name postfix and `LocalGroupMember` membership, managed on the Groups page; active group assignments applied in dependency order — namespace, role, claim — with provenance 'group-rule'; stale group-derived rows dropped, admin rows untouched; sync re-applies for changed memberships; disabled = rules off, login never blocked) | `src/modules/security/services/ad-group.service.ts`, `controllers/ad-group.controller.ts` (`/api/ad-groups`), admin-web **Groups** page | ✅ 2026-12-27 |
| **Back-channel logout: IdP signs ES256 logout_token, POSTs per registered URI; SDK receiver verifies + primes deny-cache** | `BackchannelLogoutService` + SDK `IamBackchannelController` | ✅ Phase 4 |
| **Session views enriched (user, device, ip) + who's-online grouping; revoke now SWEEPS token families (failed refresh, docs/05)** | `SessionController` + registry grant sweep | ✅ Phase 4 |
| **Phase 4 e2e: 7 scenarios (rules lifecycle, revoke sweep, audit, views, hr-portal second client, lockout-last)** | `test/phase4.e2e-spec.ts` | ✅ Phase 4 |
| **RedisOidcAdapter is the ONLY runtime adapter** (REDIS_URL required, no in-memory fallback; single-use `consume` via a separate marker key so a code redeemed on one replica reads consumed on all) + contract tests proving memory ≡ redis semantics | `src/common/libs/oidc/adapters/redis.adapter.ts` + spec | ✅ |
| **ThrottleCounterStore: Redis only** (shared across replicas; sliding window + lock applied by one atomic Lua script so concurrent failures cannot lose a count; `justLocked` fires once per crossing). Memory store survives as a test double | `src/modules/security/services/throttle-stores.ts` + spec | ✅ |
| **RedisLockService** (`SET NX PX` + compare-and-release/extend) — guards the directory sync so N replicas run one import | `src/common/infrastructure/redis/redis-lock.service.ts` + spec | ✅ |
| **AlertDispatcher: lockouts + failed back-channel deliveries → structured warn log always, IAM_ALERT_WEBHOOK POST when set; SDK pages broker signature violations** | `src/modules/security/services/alert-dispatcher.service.ts`, SDK broker.service | ✅ Phase 4 |
| **JWKS rotation runbook + executable script (add overlap → prune; guards refuse double-overlap and zero-key states)** | `docs/11-jwks-rotation-runbook.md`, `scripts/rotate-jwks.mjs` | ✅ Phase 4 |
| **Second fixture client (hr namespace) + hr catalog entries; e2e proves the code flow AND claims-namespace isolation** | `test/support/fixture-clients.ts`, phase4 e2e | ✅ Phase 4 |
| **Refresh-token replay detection audited + alerted (provider grant.revoked hook → SecurityEvent; family revocation e2e-verified)** | session registry + phase4 e2e | ✅ Phase 4 |
| **Session registry expiry reconciliation**: `sessionGetActive` filters `expiresAt > now()` and a 5-min idempotent sweep flips lapsed rows to `expired` (previously nothing wrote that state, so dead sessions stayed "active" forever) | `SessionRegistryService.sessionSweepExpired`, Sessions page "Last refresh" column | ✅ |
| ~~Single-flight refresh in the SDK~~ | SDK deleted — **the guarantee is now the client's obligation**: rotation is strict and unconditional, and docs/14 §1.6 tells integrators to serialize refresh per token across replicas | ⚠️ contract-only |
| **No server-side grace window** (docs/05, docs/08 corrected — the previously documented 30 s window never existed; masking the consumed flag would let a replayed stolen token work for the window) | `oidc-provider.factory.ts` (`rotateRefreshToken: () => true`) | ✅ |
| **Directory import & sync (docs/03)**: `AdSyncService` lists the whole domain over paged LDAPS (`LDAP_BIND_DN` service account), upserts users by objectSid, tracks `adEnabled`/`adSyncedAt` separately from admin `status`, sweeps vanished accounts to `adEnabled=false` (never deletes), optional `AD_SYNC_INTERVAL_MINUTES` / `AD_SYNC_ON_STARTUP` | `src/modules/identity/services/ad-sync.service.ts`, `controllers/ad-sync.controller.ts` (`POST /api/ad/sync`, `GET /api/ad/sync/status`, `GET /api/ad/directory`), `Administration` card in admin-web | ✅ |
| **Pre-assigning claims before first login**: imported users are grantable, and `POST /api/users/bulk-claims` grants one key to many users (`{ granted, skipped }`); the claim is in the token on the first login because `extraTokenClaims` re-reads grants | `claims/controllers/bulk-grant.controller.ts`, `ClaimsService.claimsBulkGrant`, Users-page multiselect | ✅ |
| **Binary `objectSid` decode**: AD returns objectSid as a Buffer; `String(buffer)` corrupted the canonical `(source, externalId)` key. `sidToString()` + `isAccountDisabled()` in one util, used by both the login and sync paths | `src/common/utils/sid.ts` (+ `sid.spec.ts`) | ✅ |
| **Dev Samba DC auto-seeds test users** (`deploy/samba-seed-users.sh` chained into the image's provision command; idempotent, configurable via `SEED_USERS`/`SEED_USER_PASSWORD`/`SEED_USER_GROUPS`) | `compose.dev.yml`, `deploy/samba-seed-users.sh` | ✅ |
| Session registry (who's online, revoke) wired to provider session destruction + broker publish | `src/modules/session/` | ✅ |
| Admin API: users CRUD, claims/grants, sessions — all behind AdminGuard (+ Swagger at `/api`) | controllers | ✅ |
| Seed: dev users (admin local, jdoe AD) only — no seeded OIDC clients or catalog | `prisma/seed.ts` | ✅ |
| Dev compose (Redis, RabbitMQ, Samba AD DC) + JWKS generator | `compose.dev.yml`, `scripts/generate-jwks.mjs` | ✅ |
| E2E driver (full OIDC round-trip in Node, no browser) | `scripts/e2e-login-flow.mjs` | ✅ |
| Tests: IdP e2e (19 passing, incl. 2 real-SDK interop cases) + unit 28 + SDK suite 23 | `test/`, `libs/iam-sdk/test/` | ✅ |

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

## Phase 2 verification (broker + admin guard)

E2E-verified in `test/app.e2e-spec.ts` (15 passing) and `test/broker.contracts.spec.ts` (5 passing):

- **AdminGuard**: anonymous → 401; garbage token → 401; wrong credentials → 401; valid admin JWT → 200 on users/catalog/sessions; revoked sid → deny-cache kills the token (Session table check)
- **Catalog sync**: a signed envelope of BARE claims (`products/list`) → the IdP composes `inventory.products.list` from the verified client row, lands it `approved` with `source='broker'` + audit row `consumed=true`; a namespace-prefixed claim (`inventory.evil.claim`) → rejected (clients do not own the prefix); an unknown `client` → rejected; bad signature → rejected; stale envelope (> 5 min) → rejected. Each rejection leaves a `consumed=false` audit row.
- **Reconciliation**: a claim the client stops declaring → `retired`; an admin-registered row in the SAME namespace → untouched (only `source='broker'` is retireable); a retired claim declared again → grantable again.
- **Runtime binding (Event B)**: retired. A signed `iam.user.claims.granted` is rejected at the boundary with `consumed=false` + the "admin console only" reason; no grant row is written (covers both the own-namespace and cross-namespace cases)
- **Revocation flow**: `POST /api/sessions/:sid/revoke` → registry row `revoked` + provider session destroyed + `iam.session.revoked { sid, sub }` published on the broker
- **Unit**: canonical JSON key-order independence; HMAC tamper detection (service + payload escalation); freshness window; namespace ownership incl. dot boundaries (`inventory2` ≠ `inventory`)

### Broker security model (as implemented)

Every envelope: `{ event, service, emittedAt, payload, signature }` — HMAC-SHA256 over canonical JSON (sorted keys), constant-time compare, 5-minute freshness window, per-service keys in `OidcClient.brokerKey`, namespace ownership enforced TWICE (consumer re-checks even though the service checks too). Services may only publish `iam.claims.catalog.sync`; `iam.user.claims.granted` is denied by policy (`DENIED_SERVICE_EVENTS`) and audited as rejected. IdP-emitted events (`iam.session.revoked`, `iam.user.claims.updated`) are signed with `BROKER_IDP_KEY`. Every accepted AND rejected event lands in the `BrokerEvent` audit table.

### Admin claim tree

`idp.admin` (full surface, what the seed grants) → `idp.admin.users` / `idp.admin.claims` / `idp.admin.sessions`. Matching is the same `hasClaim()` dot-boundary algorithm services use — the IdP eats its own dog food. Admin login: `POST /api/auth/admin-token` exchanges the env-defined credentials (IDP_ADMIN_USERNAME/_PASSWORD — no DB user) for a 30-minute admin JWT; the console's SSO login and the seeded admin user were removed 2026-12-07.

Still unimplemented (planned, by design, later phases): horizontal packaging
(the IdP process is stateless — Redis holds all ephemeral state and durable
data is in SQL Server via `@prisma/adapter-mssql`, so N replicas can share
the same database), admin UI polish, two real
client services on the SDK (Phase 3 exit demo).

## How to run (dev)

```bash
npm install
cp apps/idp-api/.env.example apps/idp-api/.env   # IDENTITY_DEV_MODE=true → fixture AD user jdoe
cd apps/idp-api
node scripts/generate-jwks.mjs                    # writes OIDC_JWKS into .env
npx prisma db push --accept-data-loss            # applies schema to SQL Server
npx tsx prisma/seed.ts                           # dev users (admin/admin, jdoe)
cd ../..
npm run build && npm run start:prod -w @idp/idp-api   # or: npm run dev -w @idp/idp-api
node scripts/e2e-login-flow.mjs                       # full OIDC round-trip check
```

Admin API: `http://localhost:3000/api` (Swagger UI in dev). Discovery: `http://localhost:3000/oidc/.well-known/openid-configuration`.

> **Layout note (2026-12-01):** the IdP moved from the repo root into
> `apps/idp-api` (npm workspaces + Turborepo). Paths like `src/common/...` in
> this document are relative to that package; `scripts/` in the block above
> refers to `apps/idp-api/scripts/` for the JWKS commands and to the repo-level
> `scripts/` for the smoke drivers. Test commands also moved: run them from the
> repo root (`npm test`, `npm run test:e2e`) or scoped with
> `npm run test -w @idp/idp-api`. Both the old inventory-demo package and the
> Next.js dummy clients were removed; the integration path is specified by
> docs/14 and exercised by the IdP's e2e suites (which create their own
> fixture clients via `test/support/fixture-clients.ts`).
> Test counts quoted later in this document are the historical per-phase
> results, not the current totals.

## Key gotchas discovered (for future contributors)

1. **`exclude` patterns for `setGlobalPrefix`** use path-to-regexp: `interaction/:uid` works, `interaction/{_uid}` is treated as a literal and silently never matches.
2. **`params.scope` in oidc-provider v9 is a `Set`**, not a string — `addOIDCScope` accepts Sets, but join before logging/branching.
3. **Removing the consent prompt** means the login interaction must itself create and save the Grant with the requested scopes (`finishLogin`), or authorization fails with `access_denied — no scope was granted`.
4. **vitest + package.json `imports` aliases**: Vite resolves `#modules/*` → `./dist/*` (compiled), while relative imports hit `./src` — two module graphs, DI token mismatches. Fix: explicit `resolve.alias` to `src` in `vitest.config.e2e.ts`. Production (`node dist/main`) is unaffected.
5. **Interaction cookies are path-scoped** to the `interactions.url` destination — login routes must live at exactly `/interaction/:uid` (excluded from the global `api` prefix).
6. List-like fields have no scalar list columns in the SQL schema — `redirectUris`/`clientIds` are JSON-encoded strings; parse at the edges.
7. The provider is a **Koa app** in v9; mounting into Express goes through `provider.callback()` (a Node req/res handler) with the `/oidc` prefix stripped from `req.url` before it (see `main.ts`).
8. **`offline_access` needs `prompt=consent`, and `prompt=consent` needs a registered consent prompt** — removing the consent prompt from the interaction policy silently disables refresh tokens. Keep a zero-checks consent prompt and resolve it via the `consent: { grantId }` interaction result (see factory + `finishLogin`).
9. **Nest DI cannot resolve TypeScript interfaces** — `constructor(private driver: BrokerDriver)` compiles but fails at runtime with `Nest can't resolve dependencies of the BrokerService (…, ?)`. Always `@Inject(Token)` when the parameter type is an interface.
10. **The provider's keystore is a true private field** (`#int`) in oidc-provider v9 — no external accessor. Read the `OIDC_JWKS` environment keyset instead (strip `d` for public-only use, as `AdminGuard` does).
11. **Provider→registry wiring needs a post-DI hook** (`registerSessionRegistryHook` called from `SessionModule.onModuleInit`), because OidcModule's factory injects Claims/Users contracts and importing SessionModule there would create a DI cycle.
12. **amqplib 2.x renamed `Connection` → `ChannelModel`** — `connect()` resolves a model (EventEmitter) with `createChannel()`/`close()`; old `Connection`-typed code does not compile against `@types/amqplib@0.10.8` for v2. The SDK and IdP drivers both use `ChannelModel`.
13. **Express 5 moved the router** from `app._router` to `app.router` — the SDK's catalog scanner reads `expressApp.router?.stack ?? expressApp?._router?.stack` to work on both.
14. **`isolatedModules` forbids re-exporting types without `export type`**, and decorated constructor signatures must import types via `import type` — plain value re-exports of interfaces fail the SDK build.
15. **Inline `import('…')` types vanish from emitted decorator metadata** — `constructor(x: import('pkg').Thing)` compiles to `Object` in `design:paramtypes`, which Nest cannot resolve at runtime. Value-import the class and type the parameter with the imported name. Same class of bug: a plain (un-decorated) options-object constructor parameter on a guard registered as a class provider surfaces as an unresolvable `?` — inject it through an `@Inject(SYMBOL)` token instead (see `IamGuard` + `IAM_GUARD_OPTIONS`).
16. **Vite's package `types` condition splits module graphs in vitest** — a TS spec importing `@idp/iam-sdk` resolves to the SDK's **src/** while the compiled app under test uses **dist/**: two `Symbol()` tokens, so `overrideProvider`/DI silently miss. Cross-package e2e specs must pull runtime values from the same registry the dist uses (`createRequire` anchored at a compiled module, per `demo.e2e-spec.ts`) — never a bare package-name import. Related: importing the IdP's compiled `dist/foo.js` from a spec makes vitest follow its source maps and fail on internal relative `.js` specifiers; a local factory module that `await import()`s the dist keeps the chain on plain Node resolution (`apps/inventory-demo/test/idp-app.factory.ts`). That factory now imports **`@idp/idp-api/dist/…`** rather than `../../../dist/…`: `@idp/idp-api` declares no `exports` map, so deep paths resolve literally through the workspace link and stay on plain Node resolution.
18. **oidc-provider v9 event names** — model lifecycle events are `<snake_case(kind)>.<saved|issued|destroyed>` and pass ONLY the model (no ctx): `access_token.issued`, `refresh_token.issued`, `session.saved`. Use model fields (`sessionUid`, `clientId`, `accountId`) directly — there is no `token.issued` and no `ctx.oidc`. Static token-family revocation is `provider.<Model>.revokeByGrantId(grantId)` (there is no `provider.Grant.revoke`).
19. **The provider keystore is ES256/EC** (docs/02) — anything signing with the IdP's key (logout_token) must filter `kty: 'EC'`, `importJWK(jwk, 'ES256')`; a copy-pasted RSA filter fails at revoke-time with 'no private RSA signing key', not at boot.
20. **Persistent credential lockout outlives test runs** — failed logins persist `LocalCredential.failedAttempts/lockedUntil` (by design, docs/08). Suites that assert on login outcomes MUST reset those rows in beforeAll, and suites that deliberately lock the admin login (Phase 4) poison every suite that runs after — every suite resets in beforeAll; the root e2e config pins `fileParallelism: false` so order is deterministic.
23. **Guards resolved in the HOST module's injector must have every constructor dependency exported** — adding a non-token class parameter (`SharedDenyListClient | null`) to IamGuard made Nest fail resolution inside the demo's AppModule (index-1 `?`). The fix pattern: a Symbol DI token (`SHARED_DENY_LIST`), ALWAYS provided (null when unconfigured) and added to the module's exports next to `IAM_GUARD_OPTIONS`.
22. **`useFactory` with a dynamic `import()` must be `async`** — an `await` inside a non-async factory is a PARSE error caught only at test-collection time, not at `tsc`.
21. **RFC 8707 `resource` must ALSO go to the token endpoint** — oidc-provider issues a JWT access token only when the token exchange carries the resource parameter (it keys the ResourceServerInfo/audience). Omitting it does NOT error: you silently get an opaque token. The SDK's exchangeCode already sends it (`oidc-client.service.ts`); hand-rolled test exchanges must too.
24. **`String(objectSid)` is not the SID** — ldapts returns AD's binary SID as a Buffer; stringifying it yields unstable garbage, so the same account got a different `externalId` at sync time than at login time. Always decode with `common/utils/sid.ts`.
25. **A sync must never stamp state it did not observe** — `adSyncedAt` means "a sync run saw this row". Stamping it on a successful JIT login would make a mis-scoped service-account search able to disable a user who can still authenticate; the vanished-account sweep therefore only touches rows with a non-null `adSyncedAt`.
26. **cmd.exe keeps single quotes** — `samba-tool user create user1 'pass'` on Windows stores `'pass'` including quotes, and the LDAP bind then fails with DSID 52e / error 0x31, which looks exactly like an application credential bug. Reset with `--newpassword=pass` (no quotes). `deploy/samba-seed-users.sh` avoids this by passing the password as an argv element.
27. **`GROUPS` is a bash readonly array** — `GROUPS="${SEED_USER_GROUPS:-}"` fails silently and the variable keeps the caller's gid list (`0` for root), which then got passed to `samba-tool group addmembers`. Name such variables something else (`SEED_GROUPS`).
28. **A rebuilt AD domain renumbers every SID** — `docker compose down -v` provisions a fresh domain SID, so all usernames persist but every `objectSid` changes. A sync keyed only on `(source, externalId)` then sees a permanent username collision; it must re-key the existing row (see `rebound` in `AdSyncService`).
29. **`prompt=consent` is pending on EVERY authorization, so the login interaction must resolve it silently or SSO breaks** — `offline_access` forces clients to send `prompt=consent`, which leaves the consent prompt outstanding even for a user who already has a live IdP session. The provider then redirects to `interactions.url` with `prompt.name === 'consent'`, and a login form there means every second client asks for the password again. `LoginInteractionController.ssoAccountFor()` auto-finishes the interaction when (a) only `consent_prompt` is outstanding — any other reason, e.g. `native_client_prompt`, is a deliberate security prompt and must show the form — (b) the interaction carries a session snapshot whose Session row still resolves, and (c) the user is still `active`. Pinned by `test/sso-session.e2e-spec.ts`.
30. **A relying app deleting its own cookie is not a logout** — the IdP session survives, so "Sign in with SSO" silently signs the same user straight back in, and there is no way to switch accounts. Clients must do RP-initiated logout: navigate the BROWSER to `/oidc/session/end?client_id=…&post_logout_redirect_uri=…`, follow the provider's confirmation form, then `POST /oidc/session/end/confirm`. The URI must be in the client's `postLogoutRedirectUris` (prisma seed) or the IdP rejects it with `invalid_request` — and because that rejection is part of a redirect chain, the visible symptom is again a logout that seems to do nothing. `test/sso-session.e2e-spec.ts` pins both halves: app-local logout leaves the session alive, IdP logout forces the form.
31. **The provider's built-in UserInfo endpoint rejects every token this IdP issues** — `lib/actions/userinfo.js` refuses any access token carrying an `aud` (RFC 9068 assumes the audience is a downstream resource, not the IdP), and `lib/models/formats/jwt.js` refuses to mint an audience-less JWT at all. Since every token here is a resource-indicator JWT with `aud = <issuer>/rs/<ns>`, `/oidc/me` answered 401 for all of them while discovery kept advertising `userinfo_endpoint` — a standards-based client's post-exchange profile call could never succeed. Fixed by serving `/oidc/me` ourselves: `OidcUserinfoService` verifies signature + `iss` + `exp` with the public JWKS, requires the `openid` scope, applies the same session deny-cache as `AdminGuard`, and releases claims per `profile`/`email` scope. It is mounted from `mount-oidc-provider()` BEFORE the provider handler (the provider is registered ahead of the Nest router, so a controller cannot intercept it). Pinned by `test/oidc-contract.e2e-spec.ts`.

## docs/08 security review (Phase 4 closure, 2026-11-29)

Every row of [08](./08-security-considerations.md) against the code as built:

| docs/08 mitigation | Status | Where |
| --- | --- | --- |
| LDAPS only, CA validation, refuse on cert failure | ✅ implemented (live-DC path; dev runs the fixture) | `ad-identity-source.provider.ts` |
| AD password transient only | ✅ by design — bind call, never logged/persisted | resolver + AD source |
| Login-page brute force: rate limit per username + source IP | ✅ 5/5min → 15min lock, ip threshold 4× (fixed lockout window, not exponential backoff — documented simplification) | `login-throttle.service.ts` |
| argon2id, min length (permanent passwords, admin/client-managed) | ✅ | `password.ts`, local source, interaction flow |
| Local lockout mirror (`failed_attempts`/`locked_until`) | ✅ | local source + users service |
| Local-first then AD (no typo-driven AD binds) | ✅ (incl. the Phase 4 resolver fix) | `identity-resolver.service.ts` |
| Refresh rotation + reuse detection → family revoke + **audit event** | ✅ — provider replay path emits `grant.revoked`, hooked into SecurityEvent; e2e replays a rotated token and asserts family death + audit row | phase4 e2e |
| Short AT TTL, `sid` + `jti` in tokens | ✅ | oidc config, `extraTokenClaims` |
| Revocation: family kill + broker + deny-cache in seconds | ✅ (grant sweep added in Phase 4) | session registry, SDK |
| Redis deny-list hard guarantee (shared, opt-in) | ✅ IdP writes `iam:denylist:sid:<sid>` on revoke; SDK guard opts in via `sharedDenyListRedisUrl` (one extra GET, fail-open on Redis errors); key layout contract-tested from BOTH sides | `shared-deny-list.service.ts`, SDK `shared-deny-list.client.ts` |
| Secure/HttpOnly cookies, idle+absolute session timeouts | ✅ provider config (secure flag asserted in the TLS staging pass, not in dev http) | oidc config |
| JWKS `kid` rotation, keys never leave IdP, rehearsed runbook | ✅ docs/11 + script | `apps/idp-api/scripts/rotate-jwks.mjs` |
| IdP owns the namespace prefix (verified client row) | ✅ | broker consumer |
| Per-service HMAC on broker messages | ✅ | envelope verify (IdP + SDK) |
| No approval queue — catalog is a menu, the grant is the gate | ✅ | catalog service |
| Reconciliation: retire claims a client stops declaring | ✅ sync-time (only `source='broker'` rows) | catalog service |
| Retired entries after a missed heartbeat | ❌ **not implemented** — there is no timer; a service that never syncs keeps its entries until an admin retires them. (Earlier revisions of this table wrongly claimed a "heartbeat sweep".) | — |
| `hasClaim` dot boundaries, one implementation | ✅ SDK | sdk utils |
| Wildcard "covers future actions" hint / effective-permissions view | ⏳ API surface done; the admin UI (web) is not built — hints live in the API responses for now | claims controller |
| `auth_source` audit-only | ✅ guards read `claims` only | SDK guard |
| Per-service audience (`aud`), no cross-service claims | ✅ e2e-proven for the HR and sales fixture clients | phase4 e2e |
| Admin = claim-gated, password ops local-only, audited actions | ✅ | admin guard + SecurityEvent |
| Swagger off in prod | ✅ template default | main.ts |
| Dev AD never touches prod AD | ✅ fixture-user dev mode (equivalent to the Samba container plan) | `IDENTITY_DEV_MODE` |
| Secrets via Joi-validated env, none in repo | ✅ | config files |
| Alerts for reuse / lockout / broker violations | ✅ AlertDispatcher + SDK webhook (IAM_ALERT_WEBHOOK) | security module, SDK |

Two ⏳ rows are production-wiring items (shared Redis deny-list check in the guard; admin web UI), both explicitly scoped out of v1 core and listed in the docs/09 open decisions.

17. **Test-suite files must match their vitest `include` exactly** — `demo.e2e-spec.ts` does NOT match `**/*.spec.ts` (tinyglobby is literal about the `.spec.ts` suffix). Use `**/*.e2e-spec.ts` for e2e suites, mirroring the root config. And suites sharing the IdP SQL database must reset shared rows (catalog statuses, grants) at the top — several 500s/`expected pending` failures were stale state from a previous suite's run, not code bugs.

## Phase 3 verification (SDK)

SDK unit + integration suite (`cd libs/iam-sdk && npm test` — 23 passing):
- `hasClaim` mirror: same dot-boundary matrix as the IdP (incl. `inventory2` ≠ `inventory`)
- Envelope: canonical-JSON key-order independence; HMAC round-trip + tamper rejection (service/payload escalation); freshness window; deterministic hex
- Deny-cache via memory driver: verified+fresh `iam.session.revoked` primes the cache; bad signature / stale / service-published-on-inbound-channel all dropped; `iam.user.claims.updated` bumps the version
- `IamGuard` integration (real Nest routing + real ES256 JWTs + a real JWKS HTTP endpoint): 401 missing/garbage/expired; 403 insufficient claims; 200 for covering grants at every depth; un-decorated routes need only a valid token; **revoked sid kills a valid JWT on the next request**
- Catalog scanner on a real Express app: decorated routes only, deduped, titles default to route path; empty router handled

Cross-implementation interop (`node scripts/sdk-idp-interop.mjs` — all ✅):
SDK-signed catalog sync / revocation envelopes are accepted by the IdP's verifier; canonical JSON implementations agree; tampered envelopes rejected. Plus: the **compiled** SDK package (`@idp/iam-sdk`, workspace-linked) signs envelopes the **compiled** IdP accepts — and the IdP's own e2e suite now includes a test where the real SDK package drives the running IdP end-to-end (bare catalog sync → `approved` under the publisher's namespace).

## Phase 3 exit demo: `apps/inventory-demo` (full-stack e2e, 9/9) — REMOVED 2026-12-06

> **This app was removed from the repo** (2026-12-06): its SDK-integration
> role is covered by the e2e suites, and the client integration contract is
> docs/14. The Next.js dummy clients (`apps/hr-portal-next`, `apps/sales-portal`)
> were removed later as well. The section below is the historical record of
> what the demo verified at Phase 3 exit.

A real client service whose entire IAM surface is `src/app.config.ts` +
`@RequireClaim` decorators — the Phase 3 exit criteria verbatim. The suite
boots the compiled IdP (reproducing `main.ts`'s provider mount) and the
compiled demo in one process, wired by a bridge driver (demo's BrokerDriver
implementation: IdP outbound → demo deny-cache; demo outbound → IdP
consumer). Verified scenarios:

1. Catalog scan: the demo's BARE `@RequireClaim` claims (`products/list`) are
   published; the IdP prefixes them from the verified client row, so
   `inventory.products.list` etc. land **grantable immediately** (`source='broker'`)
2. The structured tree shows the prefixed surface (products create/delete/list,
   reports export/view, team roster); the approval queue does not exist
3. Login round-trip THROUGH the demo: `/api/auth/login` → IdP `/oidc/auth`
   (PKCE S256 + resource + auto `prompt=consent`) → interaction → callback →
   code exchange → access + refresh tokens
4. The AT carries `claims[]` + `sid` for the demo's resource
5. Enforcement: products 200 with covering grant, anonymous 401
6. Claims lifecycle: revoke the service-level grant → SAME token still 200
   (claims embedded at issue time) → refresh → 403 → restore
7. **Session revoke → deny-cache**: IdP `iam.session.revoked` crosses the
   bridge, the still-valid JWT dies on its next request (401)
8. **Services cannot grant**: `/api/team/promote` no longer exists (404), and a
   correctly-signed `iam.user.claims.granted` injected on the bridge is
   rejected by the IdP — no grant row appears
9. IdP discovery sanity on the live app

## Sandbox verification summary

- `npm run build` → 0 errors (root; workspaces excluded from root tsc)
- `cd libs/iam-sdk && npx tsc -p tsconfig.json` → 0 errors; `npm test` → 23/23
- `cd apps/inventory-demo && npx tsc -p tsconfig.json` → 0 errors; `npm test` → 9/9 (app since removed — see above)
- `npm run lint` → 0 errors (2 pre-existing warnings in template files)
- `npm run test` → 20/20 unit tests (broker contracts + SDK suite via root vitest)
- `npm run test:e2e` → 47/47 IdP (guard, broker consumer, catalog sync + reconciliation, revocation flow, real-SDK interop)
- **Cross-suite idempotency**: root e2e → demo e2e → root e2e → demo e2e, alternating — 19/19, 9/9, 19/19, 9/9
- `scripts/e2e-login-flow.mjs` → all 17 assertions passed (refresh lifecycle: rotation, replay rejection, family revocation)
- `scripts/sdk-idp-interop.mjs` → all 4 checks ✅

## Admin web console (apps/admin-web) — 2026-11-29

Phase 1 shipped (the docs/09 open decision, partially closed): a React admin
SPA — pure API client, zero server-side UI in the IdP (which stays API +
Swagger only, per architecture decision). Vite + React 19 + react-router, no
UI kit.

- **Auth**: admin login via `/api/auth/admin-token` (env-defined credentials)
  → Bearer in localStorage; nav sections gated on the token's `idp.admin.*`
  claims. Production login = same context shape, OIDC code flow (future).
- **CORS**: IdP `enableCors` on `ADMIN_WEB_ORIGIN` (default Vite's 5173);
  dev also uses the Vite `/api` proxy — same-origin, CORS as fallback.
- **Pages**: Users (grant/revoke direct claims, revoke-all sessions),
  Online sessions (per-user groups, revoke → deny-list + broker event),
  Claim catalog (register/retire, tree view showing each entry's source —
  `service` = declared by the client's sync, `admin`/`seed` = registered by
  hand), Security (event stream + group rules). There is no Pending-approvals
  page: the catalog is a menu, and the admin grant is the access decision.
- **Verified against the live API** (curl smoke + vite preview proxy):
  login 201, all endpoints mapped to real shapes — paged user envelope,
  sessions grouped by user, `claimKey` grant body, catalog `entries[]`
  with full 3-part keys only, group rules `{groupName, claimKey}`.
- The 400s cleanup landed with the claims error-mapping pass
  (`mapClaimErrors`): invalid claim keys, not-in-catalog and retired
  grants, and short catalog keys all return 400 + message. Closed out in
  the 2026-11-30 sweep below (group-rules were still escaping as 500s).

## Repo health pass — 2026-11-30

Two batches of cleanup, both verified against the live API and the full
test matrix (unit 54/54, SDK 28/28, e2e 27/27, demo 10/10, tsc 0 errors,
`nest start` compiles and boots — it previously failed to compile).

**Batch 1 — the 25 pre-existing tsc errors + 2 never-running suites:**

- `amqp-broker.driver.ts`: amqplib ≥2 renamed the connect() result to
  `ChannelModel` (the old `Connection` is now the low-level socket type);
  rewrote to local-const style for optional-field narrowing.
- `login-throttle.service.ts`: `ipKey(ip?)` returned `string | undefined`
  into `string` params; now `ipKey(ip: string)` with call-site guards.
- `config.type.ts`: the `broker` namespace was registered but missing
  from the `Configs` type — every `configService.get('broker')` was
  untyped.
- `redis.module.ts`: ioredis 6 dropped the callable default export —
  named `Redis` export.
- `oidc-provider.factory.ts`: **real bug** — `refresh_token.issued` never
  fires (opaque-format tokens always emit `saved`; `issued` is the
  JWT-format branch). The refresh-flow session→client tracking was dead
  code; now listens on `refresh_token.saved`.
- `oidc.module.ts`: duplicated `inject` key (first one silently lost).
- vitest 3→4 fallout: `libs/iam-sdk` had NO tsconfig (esbuild can't
  follow `extends`, so decorators stayed unlowered → fake SyntaxError —
  its iam-guard suite never ran); `apps/inventory-demo` (removed 2026-12-06) had vitest 3.2.7
  nested (root has 4.x) and vitest 4's dual module evaluators (vite vs
  node) gave Nest two IamGuard classes. Fixed: self-contained SDK
  tsconfig (build variant at tsconfig.build.json), vitest ^4.1.2
  everywhere, demo spec pulls SDK runtime values via createRequire
  anchored at its compiled dist (same registry as AppModule), root e2e
  config no longer sweeps up the demo suite (it has its own runner).

**Batch 2 — admin API validation errors (found during the admin-web
smoke):** claims-service validation failures now map to 400/404 with
actionable messages instead of bare 500s — invalid claim key (with the
expected grammar), not-in-catalog (pointing at the catalog
endpoint), unknown user 404, inactive user 400, catalog upsert 400 on
short/invalid keys with the skipped list (previously silent skip), and
retire on missing keys 404. Domain errors are typed
(`claim-errors.ts`) and translated at the controllers
(`mapClaimErrors`) so the broker consumer path keeps its own audit
catch — HTTP semantics live in the HTTP layer only.

## Admin console Phase 2 — 2026-11-30

Closes the three leftovers from the Phase 1 console note (effective-
permissions view, OIDC login, typed client generation). Verified end to
end: tsc 0, unit 54/54, SDK 28/28, e2e 27/27, demo 10/10, and a full
live OIDC login (`scripts/smoke-admin-oidc.sh`).

**Effective permissions** — `GET /api/users/:id/claims/effective`
(`EffectiveClaimsService`): every grant joined with provenance (admin /
AD group-rule / `svc:` broker binding — the last is LEGACY, since clients
can no longer grant) and catalog status (approved / retired / absent for
full keys; namespace grants marked n/a). The Users drawer renders it with
provenance badges and a wildcard hint for <3-segment grants; grant/revoke
actions refresh it in place.

**OIDC login for the console — REMOVED 2026-12-07.** The IdP admin is an
env-defined identity (IDP_ADMIN_USERNAME/_PASSWORD) validated by
`POST /api/auth/admin-token`; it is independent of local and AD users and
has no DB row. The SSO login (admin-console client, PKCE exchange) and the
seeded admin user were removed. Historical description follows.

*(historical)* The console was a confidential client
(`admin-console`, namespace `idp`, seeded; secret server-side only). The
SPA ran authorization-code + PKCE with `resource=<issuer>/rs/idp`, so
`extraTokenClaims` put the user's `idp.admin.*` grants into the token's
`claims[]` — the same shape the dev bootstrap minted. The browser only
ever held `{ code, verifier }`: `POST /api/auth/exchange` performed the
token exchange with the client secret and returns the access token.
Note the RFC 8707 detail: the token endpoint needs the `resource`
re-stated, or you get an opaque token instead of the JWT (the guard
needs `claims[]`/`sid`, which only the JWT carries). Login page keeps
the dev form (IDENTITY_DEV_MODE) alongside the SSO button.

**Typed client generation** — `npm run generate:admin-client`
(`scripts/generate-admin-client.js`): pulls the live `/api-json`, runs
openapi-typescript for `schema.d.ts`, and emits an operationId-keyed
fetch client (26 operations) under
`apps/admin-web/src/api/generated/`. Regenerate with the IdP running so
the schema cannot drift from the routes.

Remaining for v1 (unchanged, deployment-side): `sso.corp.local` + TLS,
JWKS rotation runbook rehearsal, staging end-to-end demo.

## API 400s cleanup — 2026-11-30

The "rough edges" note above was stale for the claims endpoints —
`mapClaimErrors` had already landed — but a live sweep found the same
disease elsewhere and one message gap:

- **Group-rules** (`POST /api/security/group-rules`,
  `DELETE /api/security/group-rules/:id`): validation failures escaped
  as bare 500s (raw `Error` throws in `GroupClaimService.ruleCreate`);
  unknown-id deletes surfaced Prisma P2025 as 500. Now 400 with the
  claim-key grammar in the message, and 404 for unknown ids.
- **Retired vs never-registered**: `claimGrant` on a retired key now
  says so explicitly ("retired — grants for it stopped at retirement")
  instead of the generic not-in-catalog message; the two cases need
  different admin actions (investigate why it was retired vs fix a typo).
- **Regression specs**: phase4 gains the group-rule 400/404 cases;
  app.e2e's `[400, 500]`-tolerant assertions are tightened to 400 +
  message-content checks.

Verified live (curl against the running IdP) and by suite: e2e 28/28,
unit 54/54, SDK 28/28, demo 10/10.

## Deployment packaging — 2026-11-30

v1 "Definition of Done" deployment side (docs/09) is packaged. See
[12-deploy-runbook.md](./12-deploy-runbook.md) for the full runbook.

- **docker-compose.yml** — the whole stack: edge nginx (plain HTTP, behind an
  outer TLS gateway for sso.corp.local) → { idp, admin-web }, redis
  (oidc-provider runtime state). RabbitMQ is an external shared broker (not
  bundled); the IdP owns exchange `idp` and production refuses the memory
  driver. The IdP reads its
  full configuration from `apps/idp-api/.env` via `env_file` — the only env
  file. SQL Server is the durable store (docs/06) — no Postgres service, by
  design.
- **admin-web container** — first Dockerfile (repo-root context, npm
  workspace install, vite build → nginx:1.30-alpine) with SPA
  history-mode fallback, hashed-asset caching, and a same-origin /api
  proxy for split deployments.
- **GET /api/health** — liveness probe for the compose healthcheck;
  deliberately no DB/broker round-trips (those services have their own
  healthchecks).
- **JWKS configuration** — the ES256 keyset lives in the `OIDC_JWKS`
  environment variable (single-line JWKS JSON), validated at boot; no key file
  or compose volume is mounted.
- **Issuer fallback fix** — the SPA's OIDC issuer default was
  `origin.replace(/:\d+$|:3000/)` which produced
  `https://sso.corp.local:3000` behind the edge. Now same-origin by
  default (edge shape), with `apps/admin-web/.env.development` setting
  `VITE_IDP_ISSUER=http://localhost:3000` for dev only (vite production
  builds provably don't bake it).

Validated in-sandbox: compose YAML parse, prod build (no dev values
baked), entrypoint JWKS logic both cases, live /api/health 200. Image
builds themselves need a docker host — first `docker compose up -d
--build` on staging is the remaining verification step (runbook §3-4).

## Console UI redesign (branch `feature/admin-console-ui-redesign`, 2026-12-14)

Status: **all phases complete**, per the plan in
[15-admin-console-ui-redesign-plan.md](./15-admin-console-ui-redesign-plan.md).
Shipped as one commit per phase on the branch; every phase landed with the
full admin-web suite green (102/102, up from the 92/92 baseline — the 10
new tests cover DataTable + Dashboard).

| Phase | What shipped |
| --- | --- |
| 1 — tokens | daisyUI dark theme (`--prefersdark`), density/radii/type tokens, `.page-header`/`.stat-card`/`.table-base`/`.table-scroll` looks, `StatusBadge` (single status→tone map). All test-asserted legacy classes kept. |
| 2+3 — shell + dashboard | `Sidebar` (grouped nav, lucide icons, claim gating identical) + `Topbar` (breadcrumb, dark toggle persisted to localStorage, admin menu); new `Dashboard` page at `/` with claim-aware stat cards, security attention strip, recent audit activity — composed only from existing GETs; unknown routes land on the Dashboard, not the Users table. |
| 4 — shared components | `DataTable` (column defs, sticky header, shared empty/loading/error states, footer slot, `onRowClick`), `PageHeader`, `EmptyState`, `useApi` hook. |
| 5 — form system | `FormField`/`FormGrid`/`FormActions`; Modal gains `sm` size + pinned footer slot. |
| 6-10 — page conversions | Security, Tokens, Sessions, Scopes, Bundles, Clients, Catalog and Users rebuilt on the shared layers; every test-asserted selector (labels, placeholders, `alert-row`, empty-state texts, pagination) kept — all 8 pages' suites pass unchanged. |

Verification per phase: `npm test` (vitest, 102/102), `npm run build`
(tsc + vite, clean), `npm run lint` (oxlint, 0 warnings). No changes under
`src/api/` — presentation-only, per the plan's non-goals.


## Admin console MUI migration (branch `feature/admin-console-mui-redesign`, 2026-12-14)

Status: **all phases complete**, per the plan in
[16-admin-console-mui-migration-plan.md](./16-admin-console-mui-migration-plan.md).
Forked from the docs/15 branch at `aa01c0a`; shipped as one commit per
phase; every phase landed with the full admin-web suite green (105/105 —
the same count as the fork point after the plan's two approved test
rewrites), `tsc` clean, `vite build` clean. daisyUI removed entirely by
the final phase; no daisy component class remains in the markup.

| Phase | Commit | What shipped |
| --- | --- | --- |
| 0 — foundation | `393287b` | MUI 9.6 + Emotion installed; `theme.tsx` with the palette captured programmatically from daisyUI's own oklch theme files (light/dark), CSS-variables mode + color schemes + CssBaseline; Tailwind `@theme inline` bridge maps the semantic color utilities onto `--mui-palette-*`; provider mounted inside `App` so the 13 test files stay provider-free; `matchMedia` stub for jsdom. |
| 1 — atoms | `22942f1` | `StatusBadge` on MUI Chip (tone map → palette colors); toast dismiss on IconButton. EmptyState/PageHeader left as pure-Tailwind markup (no daisy coupling). |
| 2 — login | `766410d` | Login page on Paper/TextField/Button/CircularProgress (h1 name + error role=alert contracts kept); dead `Form.tsx` deleted — pages always assembled `.field` markup directly. |
| 3 — modal + toast a11y | `785351b` | `Modal` rewritten on MUI Dialog (role=dialog, focus trap, Escape, scroll lock — hand-rolled equivalents deleted). Found and fixed: MUI's modal manager aria-hides every body sibling while a dialog is open, blinding the toast layer; the layer now portals into a `<slot>` element (on W3C's cannot-hide list, which MUI's own exemption logic skips). |
| 4 — table + security | `f3e894d` | `DataTable` on MUI Table (semantic roles, `rowClassName` passthrough → `alert-row`, sticky header, footer slot); Security page converted (Select/TextField/Chip/Button). Ledger §4 #1: the 3 `selectOptions` sites rewritten to open-listbox + click-option. |
| 5 — tabs + topbar | `efde4c0` | `Tabs` on MUI Tabs/Tab — the daisyUI immediate-sibling-selector hack deleted; Topbar: dark mode on `useColorScheme` (same localStorage key `idp-admin-theme`), account menu on Menu, toggle tooltip. |
| 6 — shell | `844b456` | daisyUI checkbox-hack drawer → MUI Drawer (permanent ≥ lg, temporary + backdrop below); Sidebar nav on MUI List (claim gating byte-identical); hamburger in Topbar. |
| 7 — tokens/sessions/scopes | `c6811d3` | Three pages on Paper/TextField/Button/Chip; TTL aria-labels (`…duration in minutes`) kept verbatim; Sessions' in-modal table on MUI Table. |
| 8 — clients | `3015a2f` | Secret reveal on Alert (role=alertdialog 'client secret' contract kept); trusted toggle on Switch with `slotProps input role=checkbox` (state-describing label + checkbox role preserved for tests); badges → Chip. |
| 9 — catalog + pickers | `3116a6a` + `f57e7aa` | Catalog surroundings converted; `<details>/<summary>` tree KEPT (disclosure semantics are the test contract) with hand-ported CSS in phase 11; ClaimBuilderDialog selects; NamespacePicker; ClaimTreePicker checkboxes — aria-labels moved into the input slot. Ledger §4 #2: combobox `selectOptions` sites rewritten. Fixup: staged-keys badges keep the plain remove-button markup (Chip's built-in delete icon doesn't expose the `remove <key>` accessible name). |
| 10 — users | `b4ece17` | Users toolbar/table chrome/create form; UserDetailModal (facts, namespace toggles, bundle rows, grants, effective table on MUI Table; svc: tooltip rides the label span so title assertions hold); BulkActionsModal. |
| 11 — daisyUI removal | `8d29b4f` | Last unconverted page (Bundles) moved to MUI; `@plugin 'daisyui'` deleted from styles.css; the ex-daisy classes still referenced (`.kbd`, `.badge`+tones, `details.collapse` with arrow, `.label-text`, `.alert` bases behind `.error`/`.ok`/`.toast-*`) hand-ported as plain CSS over the bridged MUI vars (scheme-aware); `daisyui` devDependency uninstalled. Built CSS verified: ported rules present, zero daisy remnants. |

Verification per phase: `npm test` (vitest, 105/105), `npx tsc -b` clean,
`vite build` clean; phase 11 additionally verified the built stylesheet
contains the ported rules and none of the removed plugin's. No changes
under `src/api/` — presentation-only, per the plan's non-goals. The two
test rewrites were the plan's pre-approved ledger items (§4 #1 select
options, #2 combobox+option-list assertions), not silent drift: every
other test file passes byte-identical.
