# Running the stack — dev & prod, backend & frontend

The one-stop reference for agents and humans who need this repo running:
which processes, in which order, with which env and credentials. Verified
against the actual code on 2026-11-30 (commit `803da65`).

## The three runnables

| Process | Port | What it is | Dev command | Prod |
| --- | --- | --- | --- | --- |
| **IdP backend** | 3000 | NestJS + oidc-provider: `/api` (admin), `/oidc/*` (protocol), `/interaction/*` (login UI), `/jwks.json` | `npm run dev` (repo root) | docker-compose `idp` service |
| **admin-web** (frontend) | 5173 | React console (vite dev) — pure API client of the IdP | `npm run dev -w apps/admin-web` | docker-compose `admin-web` (nginx, behind edge :443) |
| **inventory-demo** | 4000 | Demo client service on `@idp/iam-sdk` | `node --watch dist/main.js` in `apps/inventory-demo` | not deployed (verification tool) |

Everything is an npm workspace: install once at the root
(`npm install`) — that covers all three.

---

## Dev environment

### 0. One-time setup (repo root)

```bash
cp .env.example .env        # defaults are dev-ready (SQLite, dev identity mode)
npm install
npx prisma db push          # create dev.db from the schema
npx tsx prisma/seed.ts      # seed: admin user, demo clients, claim catalog
node scripts/generate-jwks.mjs   # signing keyset → jwks.json (git-ignored)
```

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
npm run dev            # watch mode, http://localhost:3000
```

Smoke checks:

```bash
curl http://localhost:3000/api/health          # {"status":"ok",...}
curl http://localhost:3000/jwks.json           # ES256 public key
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
npm run dev -w apps/admin-web    # vite on http://localhost:5173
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
npm run build                       # root build covers IdP + SDK + demo
node dist/main.js &                 # IdP on :3000 (or keep your `npm run dev`)
cd apps/inventory-demo
node dist/main.js                   # demo on :4000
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
npm test                 # IdP unit (54)
npm run test:e2e         # IdP e2e (28) — boots its own app, no running server needed
cd libs/iam-sdk && npm test          # SDK (28)
cd apps/inventory-demo && npm test   # demo e2e (10) — needs a FRESH `npm run build` at root first
```

The demo suite loads compiled output (`../../dist`, `../dist`) — stale
builds are the #1 cause of confusing failures there.

---

## Prod environment (docker-compose)

Full runbook: [`12-deploy-runbook.md`](./12-deploy-runbook.md). The short
version:

```bash
cp .env.production .env       # fill every <SET-ME>; compose refuses boot otherwise
mkdir -p deploy/certs         # sso.corp.local.crt + .key (internal CA)
docker compose up -d --build
docker compose exec idp npx prisma db seed
```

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
| IdP boots then 500s on login | no `jwks.json` | `node scripts/generate-jwks.mjs` |
| `P2002` on seed | dev.db already seeded | delete `prisma/dev.db`, re-run `db push` + seed |
| Console "Sign in with SSO" redirects to `:3000` from vite | stale `.env.development` missing | file exists at `apps/admin-web/.env.development`; restart vite |
| Demo login 401 `invalid_client` | seed/client mismatch | re-run `npx tsx prisma/seed.ts`, restart demo |
| Demo e2e fails on import | stale compiled dist | `npm run build` at root, re-run |
| e2e suite `EADDRINUSE :3000` | a dev server is still running | `pkill -f "dist/main"` / stop `npm run dev` |
| Prod boot fails with `required variable` | `.env` secrets unfilled | every `<SET-ME>` in `.env.production` must be set |
