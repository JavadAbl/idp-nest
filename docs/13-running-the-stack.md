# Running the stack — dev & prod, backend & frontend

The one-stop reference for agents and humans who need this repo running:
which processes, in which order, with which env and credentials. Verified
against the actual code on 2026-12-01 (monorepo layout: npm workspaces +
Turborepo).

## The three runnables

| Process | Port | What it is | Dev command (repo root) | Prod |
| --- | --- | --- | --- | --- |
| **IdP backend** | 3000 | NestJS + oidc-provider: `/api` (admin), `/oidc/*` (protocol, incl. `/oidc/jwks`), `/interaction/*` (login UI) | `npm run dev -w @idp/idp-api` | docker-compose `idp` service |
| **admin-web** (frontend) | 5173 | React console (vite dev) — pure API client of the IdP | `npm run dev -w admin-web` | docker-compose `admin-web` (nginx, behind edge :443) |
| **inventory-demo** | 4000 | Demo client service on `@idp/iam-sdk` | `node --watch dist/main.js` in `apps/inventory-demo` | not deployed (verification tool) |

Everything is an npm workspace: install once at the root
(`npm install`) — that covers all three. Turborepo orchestrates the tasks.

## Repo layout

```
apps/idp-api         the IdP (src/, test/, prisma/, its own Dockerfile + .env)
apps/admin-web       React console
apps/inventory-demo  demo client service (@idp/iam-sdk consumer)
libs/iam-sdk         shared SDK
scripts/             repo-level tooling (admin client gen, smoke drivers)
```

Cross-package edges are declared, so the task graph orders itself:
`@idp/idp-api` depends on `@idp/iam-sdk` (tests) and `@idp/inventory-demo`
depends on both. `turbo run test` therefore builds the SDK and IdP before the
demo suite runs — no manual build order.

## Task reference (Turborepo)

| Command | What it does |
| --- | --- |
| `npm run build` | builds all packages; `iam-sdk` → `idp-api` → `inventory-demo`, plus `admin-web` |
| `npm test` | unit suites (IdP 26 + SDK 28) |
| `npm run test:e2e` | e2e suites (IdP 28 + demo 10) |
| `npm run test:all` | unit + e2e |
| `npm run lint` | oxlint across all packages |
| `npm run dev` | all dev servers in parallel |
| `npm run db:push` | `prisma db push` in `apps/idp-api` |
| `npm run db:seed` | `prisma db seed` in `apps/idp-api` |
| `npm run generate:admin-client` | regenerates the typed console client from a running IdP |

Scope to one package: `npx turbo run build --filter=@idp/idp-api`, or
`npm run test -w @idp/iam-sdk`.

`test`/`test:e2e` run with `--concurrency=1` — the IdP and demo e2e suites both
bind port 3000, so they must not overlap.

---

## Dev environment

### 0. One-time setup

```bash
npm install                                  # repo root
cp apps/idp-api/.env.example apps/idp-api/.env   # defaults are dev-ready
cd apps/idp-api
npx prisma db push                           # create dev.db from the schema
npx tsx prisma/seed.ts                       # seed: admin user, demo clients, claim catalog
node scripts/generate-jwks.mjs               # signing keyset → jwks.json (git-ignored)
cd ../..
```

Dev config lives in `apps/idp-api/.env`, and `dev.db`, `jwks.json` and `logs/`
are created **inside `apps/idp-api/`** — the app resolves all three against its
own cwd. Keep it that way; running commands from the package directory is what
makes them line up.

What you get from the seed — these are the credentials every doc and test
assumes:

| Credential | Value | Used for |
| --- | --- | --- |
| Local admin | `admin` / `admin-password-123` | console login, admin API |
| Fixture AD user | `jdoe` / `domain-password-123` | dev identity source (IDENTITY_DEV_MODE=true) |
| OIDC clients | `demo-service`, `hr-portal`, `admin-console` | client services + console login |

`.env` dev defaults that matter: `IDENTITY_DEV_MODE=true` (fixture AD user,
no real LDAP), `DATABASE_URL=file:./dev.db`, `OIDC_ISSUER=http://localhost:3000`,
memory broker (no `BROKER_URL` needed), memory oidc adapter (no Redis needed).

### 1. Backend — IdP

```bash
npm run dev -w @idp/idp-api    # watch mode, http://localhost:3000
```

Run it from the repo root with `-w`, or `cd apps/idp-api && npm run dev`. Either
way the process cwd is `apps/idp-api`, which is what the cwd-relative `dev.db`,
`jwks.json` and `logs/` depend on.

Smoke checks:

```bash
curl http://localhost:3000/api/health          # {"status":"ok",...}
curl http://localhost:3000/oidc/jwks           # ES256 public key
```

Admin API bootstrap in dev (no browser needed — 30-min admin JWT):

```bash
curl -X POST http://localhost:3000/api/auth/dev-admin-token \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"admin-password-123"}'
```

That endpoint exists **only** when `IDENTITY_DEV_MODE=true` — in prod the
console logs in via OIDC (`admin-console` client, "Sign in with SSO").

### 2. Frontend — admin-web

```bash
npm run dev -w admin-web    # vite on http://localhost:5173
```

- `apps/admin-web/.env.development` sets `VITE_IDP_ISSUER=http://localhost:3000`
  (vite dev server on :5173 must reach the IdP cross-origin; CORS is allowed
  by `ADMIN_WEB_ORIGIN`, defaulting to `http://localhost:5173`).
- The vite dev server proxies `/api` → `http://localhost:3000`.
- Login: either `admin` / `admin-password-123` directly, or "Sign in with
  SSO" (full OIDC round-trip through the IdP's `/interaction` login page).
- Swagger of the API the console drives: http://localhost:3000/api-json.

### 3. Demo client service (optional — proves the SDK end-to-end)

Needs the **compiled** tree (its dev script watches `dist/`, not `src/`):

```bash
npm run build                      # turbo builds SDK → IdP → demo (+ console)
npm run start:prod -w @idp/idp-api &   # IdP on :3000 (compiled), or keep `npm run dev`
npm run start -w @idp/inventory-demo   # demo on :4000
```

First boot publishes the demo's claim catalog to the IdP as **pending**;
approve one key to make it grantable:

```bash
curl -X POST http://localhost:3000/api/claims/catalog/inventory.products.list/approve \
  -H "authorization: Bearer <admin-jwt-from-dev-admin-token>"
```

Then `http://localhost:4000/api/auth/login` → IdP login (`jdoe` /
`domain-password-123`) → back to the demo with tokens. Full route/claim map:
[`apps/inventory-demo/README.md`](../apps/inventory-demo/README.md).

### 4. Tests

```bash
npm test                 # unit — IdP (26) + SDK (28)
npm run test:e2e         # e2e — IdP (28) + demo (10); boots its own app, no running server needed
npm run test:all         # both
```

Each runs through turbo with `--concurrency=1`: the IdP and demo e2e suites
both bind **port 3000**, so they must not run at the same time. Neither `npm
test` nor `npm run test:e2e` needs a server of your own — the suites boot the
app in-process. Per package:

```bash
npm run test -w @idp/iam-sdk
npm run test -w @idp/idp-api
npm run test:e2e -w @idp/idp-api
npm run test:e2e -w @idp/inventory-demo
```

The demo package has no unit specs — its only suite is the full-stack e2e
(`test:e2e`), which is why `npm test` reports just IdP + SDK.

The demo suite loads compiled output (`@idp/idp-api/dist`, `../dist`) — turbo
builds those first via `dependsOn: build, ^build`. Stale builds are still the #1
cause of confusing failures there; `npx turbo run build --force` if in doubt.

Note: e2e suites leave persistent state in `apps/idp-api/dev.db` (login lockouts,
rules, grants). A second consecutive run can fail on that state — the fix is in
the failure-mode table below.

---

## Prod environment (docker-compose)

Full runbook: [`12-deploy-runbook.md`](./12-deploy-runbook.md). The short
version:

```bash
cp .env.production .env       # repo root; fill every <SET-ME>; compose refuses boot otherwise
mkdir -p deploy/certs         # sso.corp.local.crt + .key (internal CA)
docker compose up -d --build
docker compose exec idp npx prisma db seed
```

Compose interpolates from the root `.env` and has no `env_file` for `idp` (all
secrets arrive via `${…}` interpolation). The IdP image is built from
`apps/idp-api/Dockerfile` with the repo root as context.

Shape: edge nginx (TLS, :443) → `{ idp:3000 (isolated), admin-web:80 (static) }`
+ redis + rabbitmq. Durable data: SQLite on the `idp-data` volume; JWKS on
`idp-jwks` (auto-generated on first boot, rotation per
[`11-jwks-rotation-runbook.md`](./11-jwks-rotation-runbook.md)).

Prod differences from dev, in one table:

| Concern | Dev | Prod |
| --- | --- | --- |
| Identity | fixture `jdoe` (IDENTITY_DEV_MODE) | real LDAP (`LDAP_*` env; dev-admin-token endpoint gone) |
| Broker | in-memory | RabbitMQ (BROKER_URL required — boot fails without it) |
| OIDC runtime state | in-memory adapter | Redis (REDIS_URL) |
| Console auth | direct login or dev token | OIDC only (admin-console client) |
| Issuer | http://localhost:3000 | https://sso.corp.local (edge TLS) |
| SPA API base | vite proxy :3000 | same-origin `/api` via edge |

Verification checklist after deploy: runbook §4 (health, JWKS, console
OIDC login, SSO across clients, claims grant/revoke, revocation latency,
broker sync).

---

## Common failure modes

| Symptom | Cause | Fix |
| --- | --- | --- |
| IdP boots then 500s on login | no `jwks.json` | `cd apps/idp-api && node scripts/generate-jwks.mjs` |
| `P2002` on seed | dev.db already seeded | delete `apps/idp-api/dev.db`, re-run `db push` + seed |
| Console "Sign in with SSO" redirects to `:3000` from vite | stale `.env.development` missing | file exists at `apps/admin-web/.env.development`; restart vite |
| Demo login 401 `invalid_client` | seed/client mismatch | `npm run db:seed`, restart demo |
| Demo e2e fails on import | stale compiled dist | `npx turbo run build --force`, re-run |
| e2e suite `EADDRINUSE :3000` | a dev server (or the other e2e suite) is holding the port | stop `npm run dev` / use `npm run test:all` (serialized) |
| e2e fails *only on a second run* (`invalid_grant` at login) | persistent lockout/rule/grant state in `apps/idp-api/dev.db` from the previous run | delete `apps/idp-api/dev.db`, re-run `db push` + seed, re-run the suite |
| `npm run dev -w @idp/idp-api` runs but files/db land in the wrong place | command run from a different cwd | dev config and `dev.db`/`jwks.json`/`logs/` are package-local to `apps/idp-api` |
| `ERESOLVE` on `npm install` / `npm ci` (`openapi-typescript`) | its peer range is `typescript@^5.x`, repo is on 6 | keep `legacy-peer-deps=true` in `.npmrc` (committed) — the generator only emits `.d.ts`, it never type-checks |
| Prod boot fails with `required variable` | `.env` secrets unfilled | every `<SET-ME>` in `.env.production` must be set |
