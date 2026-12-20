# Running the stack — dev & prod, backend & frontend

The one-stop reference for agents and humans who need this repo running:
which processes, in which order, with which env and credentials. Verified
against the actual code on 2026-12-01, after the Turborepo monorepo
restructure (commit `f1cc1f7`).

## Layout first (it changed in the monorepo refactor)

```
/                         root: turbo orchestrator, docker-compose, deploy/
├── apps/idp-api/         IdP backend (Nest) — its .env, jwks.json,
│                         prisma/, scripts/ (generate-jwks, rotate-jwks) all
│                         live HERE, cwd-relative (durable data is in SQL Server)
├── apps/admin-web/       React console (vite) — .env.development, its own
│                         Dockerfile (build context is the repo ROOT)
├── apps/hr-portal-next/  dummy Next.js client (plain fetch + jose, no SDK) —
│                         Dockerfile, service in compose.dev.yml
├── apps/sales-portal/    second dummy Next.js client (hr-portal clone,
│                         sales namespace) — Dockerfile, compose.dev.yml
└── scripts/              repo-level tooling (jwks, admin client, e2e)
```

Both Next.js clients are hand-rolled against the OIDC + broker contract in
[docs/14](./14-external-client-integration.md) — plain `fetch` + `jose`, no
shared client library. They stand in for the external services that integrate
with the IdP; the contract, not an in-repo package, is the integration surface.

All IdP configured values — issuer, SQL Server, LDAP, OIDC keys, admin
credentials, logging, and infra URLs — live in `apps/idp-api/.env` (the only
env file). A missing `apps/idp-api/.env` fails config validation with
`APP_PORT: "APP_PORT" is required`, and a missing keyset with
`ENOENT: jwks.json` (see failure-modes table at the end). The full-stack
`docker-compose.yml` loads the same file via `env_file` and only overrides
the container-specific values (production mode, in-container paths, and
compose-network hostnames for Redis/RabbitMQ).

Two compose files:

| File | Purpose |
| --- | --- |
| `compose.dev.yml` | **Infrastructure only** (Redis, RabbitMQ, Samba AD DC) for running the apps locally with `npm run dev` |
| `docker-compose.yml` | **Whole stack** (edge nginx, IdP, admin console, Redis, RabbitMQ) |

## The runnables

| Process | Port | Dev (from repo root) | Prod |
| --- | --- | --- | --- |
| **IdP backend** (`apps/idp-api`) | 3000 | `npm run dev -w @idp/idp-api` | docker-compose `idp` service |
| **admin-web** (`apps/admin-web`) | 5173 | `npm run dev -w admin-web` | docker-compose `admin-web` (nginx, behind edge :443) |
| **hr-portal-next** (`apps/hr-portal-next`) | 4100 | `npm run dev -w @idp/hr-portal-next` | not deployed (verification tool) |
| **sales-portal** (`apps/sales-portal`) | 4200 | `npm run dev -w @idp/sales-portal` | not deployed (verification tool) |

One command to start everything at once (turbo, parallel):

```bash
npm run dev        # IdP :3000 + console :5173 + portals :4100/:4200
```

Install once at the root (`npm install`) — workspaces cover all packages.

---

## Dev environment

### 0. One-time setup (repo root)

```bash
cp apps/idp-api/.env.example apps/idp-api/.env    # IdP config (dev-ready defaults)
docker compose -f compose.dev.yml up -d           # Redis, RabbitMQ, Samba AD DC
npm install
npm run db:push                                  # → SQL Server schema (DATABASE_URL)
npm run prisma:generate                          # → generated Prisma client
npm run db:seed                                  # admin, demo clients, catalog
node apps/idp-api/scripts/generate-jwks.mjs apps/idp-api/jwks.json
```

`db:push`/`db:seed`/`prisma:generate` are root shortcuts into the `@idp/idp-api`
workspace — run them from the root or from `apps/idp-api`, both work.

`prisma:generate` is required on a fresh clone: the generated client is
gitignored (`**/generated/prisma`), and Prisma 7's `db push` does **not**
generate it as a side effect (the v6 `--generate` flag is gone). The seed
imports that client, so the order above matters. `npm run build` also runs it
(turbo `build dependsOn prisma:generate`), which is why an existing checkout
can appear to work without ever running it by hand.

What the seed gives you — the credentials every doc and test assumes:

| Credential | Value | Used for |
| --- | --- | --- |
| Env admin (IdP) | `admin` / `admin` (IDP_ADMIN_USERNAME/_PASSWORD) | console login, admin API — env-defined, no DB row |
| Fixture AD user | `jdoe` / `domain-password-123` | dev identity source (IDENTITY_DEV_MODE=true) |
| OIDC clients | `sales-portal`, `hr-portal` | test client services (portals) |
| Claim scopes | `sales` (services: sales), `hr` (services: hr) | bound to the matching client — its tokens only carry that service's claims |

`apps/idp-api/.env` dev defaults that matter: `IDENTITY_DEV_MODE=true`
(fixture AD user, no real LDAP), `DATABASE_URL=sqlserver://...` (local SQL Server),
`BROKER_URL`
(memory driver when absent — transport only; set to `amqp://guest:guest@localhost:5672`
+ `docker compose -f compose.dev.yml up -d rabbitmq` for the hr-portal
"publish claim catalog" button, which publishes over RabbitMQ), and
`REDIS_URL=redis://localhost:6379`. **Redis is required even in dev**: all
ephemeral state (OIDC codes/grants/tokens/sessions, throttle counters,
deny-list, sync lock) lives there, and the app fails to boot without it.
`docker compose -f compose.dev.yml up -d redis` provides it. On hosts with
no docker/redis (e.g. this sandbox), `node scripts/dev-redis-shim.mjs`
serves the subset of RESP the IdP issues on :6379, backed by ioredis-mock —
DEV ONLY, it holds no durable state and implements just the commands in
`apps/idp-api/src` (get/set[EX|PX|NX|KEEPTTL]/del/sadd/srem/smembers/
pttl/incr/expire/keys/scan + the fixed lock/throttle Lua scripts).

### 1. Backend — IdP

```bash
npm run dev -w @idp/idp-api      # watch mode, http://localhost:3000
```

Smoke checks:

```bash
curl http://localhost:3000/api/health    # {"status":"ok",...}
curl http://localhost:3000/jwks.json     # ES256 public key
```

Admin API bootstrap in dev (no browser needed — 30-min admin JWT):

```bash
curl -X POST http://localhost:3000/api/auth/admin-token \
  -H 'content-type: application/json' \
  -d '{"username":"admin","password":"admin"}'
```

That endpoint (`POST /api/auth/admin-token`) is the console's **only** login
in every environment: the IdP admin is an env-defined identity, independent
of local and AD users — no DB row, no OIDC login.

### 2. Frontend — admin-web

```bash
npm run dev -w admin-web          # vite on http://localhost:5173
```

- `apps/admin-web/.env.development` sets `VITE_IDP_ISSUER=http://localhost:3000`
  (vite on :5173 must reach the IdP cross-origin; CORS allowed by
  `ADMIN_WEB_ORIGIN`, defaulting to `http://localhost:5173`).
- The vite dev server proxies `/api` → `http://localhost:3000`.
- Login: `admin` / `admin` directly, or "Sign in with SSO"
  (full OIDC round-trip through the IdP's `/interaction` login page).
- Swagger of the API the console drives: http://localhost:3000/api-json.

### 3. Dummy clients (Next.js, optional — host or docker)

`apps/hr-portal-next` proves the framework-agnostic path (plain fetch +
`jose`, no Nest/SDK); `apps/sales-portal` is its clone against the `sales`
namespace (:4200) — a second independent test client. Two ways to run each
against the dev IdP on :3000:

```bash
# a) on the host, like the other apps
npm run dev -w @idp/hr-portal-next          # http://localhost:4100
npm run dev -w @idp/sales-portal            # http://localhost:4200
```

The Next.js client Dockerfiles still exist, but `compose.dev.yml` is
infra-only (no application services); `docker-compose.yml` runs the IdP and
the admin console. Details + env table:
[`apps/hr-portal-next/README.md`](../apps/hr-portal-next/README.md).

Login: `jdoe` / `domain-password-123`. The claims-sync e2e (16 assertions,
grant → refresh → 200, revoke → refresh → 403) runs from the host against
either shape:

```bash
node apps/hr-portal-next/scripts/claims-sync.mjs   # hr (jdoe, hr.employees.list)
node apps/sales-portal/scripts/claims-sync.mjs      # sales (jdoe, sales.deals.list)
```

### 4. Tests (turbo, from the repo root)

```bash
npm test              # all unit suites (IdP 54+, SDK 28, admin-web 40) — --concurrency=1
npm run test:e2e      # e2e suites (IdP 39, demo 10)
npm run test:all      # everything
```

Turbo wires `test`/`test:e2e` to depend on `build` — the compiled-output
staleness problem (the demo suite loads `../dist`, `../../dist`) is now
handled automatically. No manual pre-build needed.

### 5. Directory sync against the dev Samba DC (optional)

`compose.dev.yml` ships a real AD DC, so the import flow can be exercised
end-to-end on the host — LDAPS, real SIDs, real `userAccountControl`.

```bash
docker compose -f compose.dev.yml up -d samba-ad-dc     # LDAPS on :6360
```

Test users are **created automatically** on boot: the container's default
command is `samba-domain-provision && samba -F`, and compose inserts
`deploy/samba-seed-users.sh` between them (`samba-tool` needs the provisioned
DB, not a running server). The seeder is idempotent, so restarts and a full
`down -v` rebuild both work. Configure it with env vars:

| Variable | Default | Notes |
| --- | --- | --- |
| `SEED_USERS` | `user1,user2,user3` | comma-separated `sAMAccountName`s |
| `SEED_USER_PASSWORD` | `domain-password-123` | domain policy: ≥7 chars + complexity |
| `SEED_USER_GROUPS` | _(empty)_ | e.g. `Domain Admins` |

```bash
# add a user later without recreating the container
docker compose -f compose.dev.yml exec samba-ad-dc idp-seed-users
# or one-off, with different values
docker compose -f compose.dev.yml exec \
  -e SEED_USERS=alice,bob -e SEED_USER_PASSWORD='An0ther!Pass' \
  samba-ad-dc idp-seed-users
```

> On Windows cmd.exe, do **not** wrap the password in single quotes when
> calling `samba-tool` by hand — it stores them literally, and the bind then
> fails with DSID 52e / error 0x31 ("invalid credentials") that looks exactly
> like a code bug. The seeder passes the password as a properly-quoted argv
> element, so it is immune.

> **CRLF trap (Windows checkouts).** The seeder is bind-mounted into the Linux
> container. With `core.autocrlf=true`, git can hand the checkout CRLF endings
> and the container dies in a restart loop with
> `$'\r': command not found` / `syntax error near unexpected token 'do\r'`.
> `.gitattributes` pins `*.sh`, `Dockerfile*` and `*.conf` to LF, and the
> compose command strips CR into `/tmp` before running, so boot no longer
> crash-loops. A CRLF copy may still look *clean* to `git status` (the clean
> filter normalizes on the way into the index) — to rewrite it on disk, delete
> and restore just that file:
> `del deploy\samba-seed-users.sh & git checkout -- deploy/samba-seed-users.sh`

Point `apps/idp-api/.env` at the DC (no quotes, no trailing spaces):

```env
LDAP_URL=ldaps://localhost:6360
LDAP_BIND_DN=CN=Administrator,CN=Users,DC=corp,DC=local   # service account (sync)
LDAP_BIND_PASSWORD=S3cretPass!                            # SAMBA_PASSWORD
LDAP_USER_BASE=DC=corp,DC=local
LDAP_UPN_DOMAIN=corp.local
LDAP_TLS_INSECURE_SKIP_VERIFY=true                        # dev-only self-signed cert
IDENTITY_DEV_MODE=false
```

Then, with the IdP running:

```bash
node scripts/ad-list-probe.mjs "CN=Administrator,CN=Users,DC=corp,DC=local" "S3cretPass!"
node scripts/ad-sync-live.mjs     # sync → list → bulk-grant → FIRST-login token claims
node scripts/ad-sync-status.mjs   # run history (created/updated/disabled/reenabled/rebound/skipped)
```

`ad-sync-live.mjs` prints one line per step and ends with
`ALL DIRECTORY-SYNC STEPS PASSED`: it imports the domain, confirms the users
appear in `GET /api/Users?source=ad` **before any login**, bulk-grants `hr`
(override with `TEST_CLAIM`), completes a real PKCE login as `user1`, and
asserts the token carries `claims: ["hr"]` on that very first login.

**Rebuilding the DC.** `docker compose down -v` provisions a brand-new domain
with a new domain SID, so every account keeps its name but gets a new
`objectSid`. The sync detects this (same username, different SID, old SID no
longer in the directory) and **re-keys the existing row** instead of wedging
on a username collision — grants, sessions and the canonical `sub` all
survive. That shows up as `rebound=N` in the run summary.

The console equivalent is on the Users page: a **Directory** card with
"Sync from AD", an All/AD/Local source filter, a checkbox column and a
"Grant to selected" bar.

---

## Prod environment (docker-compose)

Full runbook: [`12-deploy-runbook.md`](./12-deploy-runbook.md). The short
version:

```bash
cp apps/idp-api/.env.example apps/idp-api/.env
# set the production values in apps/idp-api/.env (loaded by docker compose)
mkdir -p deploy/certs                                 # sso.corp.local.crt + .key (internal CA)
docker compose up -d --build
docker compose exec idp npx prisma db seed
```

Both Dockerfiles use the **repo root as build context** (`context: .`,
`dockerfile: apps/idp-api/Dockerfile` / `apps/admin-web/Dockerfile`) —
build from the root, not from inside the app dirs.

Shape: edge nginx (TLS, :443) → `{ idp:3000 (isolated), admin-web:80 (static) }`
+ redis + rabbitmq. Durable data: SQL Server (`DATABASE_URL`); JWKS on
`idp-jwks` (auto-generated on first boot; rotation per
[`11-jwks-rotation-runbook.md`](./11-jwks-rotation-runbook.md) — the script
ships in the image at `scripts/rotate-jwks.mjs`).

Prod differences from dev, in one table:

| Concern | Dev | Prod |
| --- | --- | --- |
| Identity | fixture `jdoe` (IDENTITY_DEV_MODE) | real LDAP (`LDAP_*` env; console admin is always the env-defined IDP_ADMIN_* identity) |
| Broker | in-memory driver (transport only) | RabbitMQ (BROKER_URL required — boot fails without it) |
| OIDC runtime state | Redis (`REDIS_URL`) | Redis (`REDIS_URL` — required, shared by replicas) |
| Console auth | env admin (`/api/auth/admin-token`) | env admin (`/api/auth/admin-token`) |
| Issuer | http://localhost:3000 | https://sso.corp.local (edge TLS) |
| SPA API base | vite proxy :3000 | same-origin `/api` via edge |

Verification checklist after deploy: runbook §4 (health, JWKS, console
OIDC login, SSO across clients, claims grant/revoke, revocation latency,
broker sync).

---

## Common failure modes

| Symptom | Cause | Fix |
| --- | --- | --- |
| Boot fails `APP_PORT is required` | `apps/idp-api/.env` missing | `cp apps/idp-api/.env.example apps/idp-api/.env` |
| Boot fails `ENOENT: jwks.json` | no keyset in `apps/idp-api/` | `node apps/idp-api/scripts/generate-jwks.mjs apps/idp-api/jwks.json` |
| `P2002` on seed | database already seeded | (SQL Server) clear the conflicting rows / recreate the `idp` database, re-run `db:push` + `db:seed` |
| Seed fails `ERR_MODULE_NOT_FOUND … generated/prisma/client.js` | Prisma client not generated (fresh clone; `db push` doesn't generate in Prisma 7) | `npm run prisma:generate` before `db:seed` |
| Console "Sign in with SSO" fails from vite | stale/missing `apps/admin-web/.env.development` | file sets `VITE_IDP_ISSUER=http://localhost:3000`; restart vite |
| Demo login 401 `invalid_client` | seed/client mismatch | `npm run db:seed`, restart demo |
| hr-portal login 502 `token_exchange_failed` / JWKS fetch errors | IdP not running on the host :3000 | start `npm run dev -w @idp/idp-api` |
| e2e suite `EADDRINUSE :3000` | a dev server is still running | stop `npm run dev` (turbo Ctrl-C kills all three) |
| Prod boot fails with `required variable` | apps/idp-api/.env missing or incomplete | copy `apps/idp-api/.env.example` and fill the deployment values (`DATABASE_URL`, `OIDC_*`, `BROKER_IDP_KEY`, admin credentials) |
| docker build can't find Dockerfile | building from inside an app dir | build context is the repo root: `docker compose up --build` from `/` |
