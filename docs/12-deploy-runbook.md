# Deploy runbook — sso.corp.local (v1 Definition of Done, docs/09)

Target shape (`docker-compose.yml`):

```
        ┌──── outer TLS gateway (https://sso.corp.local) ────┐
        │   forwards plain HTTP to edge nginx :80            │
        └───────────────────────┬─────────────────────────────┘
            ┌───────────────────┴─────────────────────────────┐
            │  edge nginx :80 (plain HTTP)                    │
            │  /.well-known/*          → idp:3000             │
            │  /api/* /oidc/*          → idp:3000             │
            │  /interaction/* /branding/* → idp:3000          │
            │  /docs* (public Swagger) → idp:3000             │
            │  /*                      → admin-web:80 (SPA)   │
            └──────────────┬───────────────────┬──────────────┘
                     ┌─────┴─────┐      ┌──────┴──────┐
                     │    idp    │      │  admin-web  │
                     │ (Nest +   │      │ (nginx +    │
                     │  oidc-    │      │  vite dist) │
                     │  provider)│      └─────────────┘
                     └──┬─────┬──┘
                ┌──────┴──┐ ┌─┴──────────────┐
                │  redis  │ │ shared RabbitMQ │
                │ runtime │ │ (external,      │
                │  state  │ │ exchange `idp`) │
                └─────────┘ └─────────────────┘
```

TLS terminates at the outer gateway; edge nginx speaks plain HTTP. The outside
gateway must forward the original `Host` and `X-Forwarded-Proto: https` so the
IdP (which trusts proxy headers) advertises `https://` endpoints in discovery.

Durable data (users, grants, session registry, audit) is in SQL Server
(configured via `DATABASE_URL`; docs/06: the SQL layer holds only durable data; codes,
grants and rotated refresh-token families live in Redis; the broker is an
external shared RabbitMQ — production refuses the memory driver; the IdP owns
exchange `idp`, and `BROKER_URL`/`BROKER_IDP_KEY` must be set in
`apps/idp-api/.env`).

## 1. Prerequisites

- Docker Engine 24+ with the compose plugin, on a host reachable as
  `sso.corp.local` (DNS or /etc/hosts on the clients).
- An outer TLS gateway terminating the certificate for `sso.corp.local` and
  proxying plain HTTP to this host's port 80, preserving `Host` and setting
  `X-Forwarded-Proto: https`.
- Run every command below **from the repo root** — compose builds the IdP from
  `apps/idp-api/Dockerfile` with the root as build context (the workspace
  lockfile lives there).

## 2. Configure

```bash
cp apps/idp-api/.env.example apps/idp-api/.env    # IdP config; set production values
# (loaded into the idp container via env_file — the only env file)
```

## 3. First boot

The database schema and bootstrap data are applied **outside** the container
(production SQL Server is managed externally — the image has no entrypoint and
never runs `prisma db push`):

```bash
npm run db:push        # schema (run where DATABASE_URL/schema access is available)
npm run db:seed        # admin + clients + catalog
docker compose up -d --build
docker compose logs -f idp                     # wait for "Nest application successfully started"
```

Supply the signing keyset in `apps/idp-api/.env` as `OIDC_JWKS` (single-line
JWKS JSON including the private `d`), copied from the deployment secret store.
For staging, generate a key directly into `apps/idp-api/.env`:

```bash
cd apps/idp-api
node scripts/generate-jwks.mjs                 # writes OIDC_JWKS into .env
```

The keyset is read from the environment at boot; no file or volume is mounted.

## 4. Verify (the Definition-of-Done checklist)

Run through this in order — each step proves one docs/09 exit criterion:

1. **Health**: `curl https://sso.corp.local/api/health` → `{"status":"ok"…}`
2. **Discovery at the issuer root**: `curl https://sso.corp.local/.well-known/openid-configuration`
   → 200 JSON whose `issuer` is `https://sso.corp.local` and whose
   `authorization_endpoint` / `token_endpoint` / `jwks_uri` are **https** under
   `/oidc/`. This is what standard OIDC clients call first; if it 404s or
   returns HTML, the edge is missing the `/.well-known/` route and no
   standards-based client will work. (`/oidc/.well-known/…` serves the same
   document.)
3. **JWKS**: `curl https://sso.corp.local/oidc/jwks` → JSON with an ES256 key
4. **Console OIDC login**: browser → `https://sso.corp.local/` → "Sign in
   with SSO" → admin credentials land you on Users.
5. **SSO moment**: register two clients in the console, log into one, then
   the other — no second password prompt.
6. **Claims enforcement**: grant a claim to a user in the console →
   their next client token carries it; revoke → gone.
7. **Revocation latency**: revoke a live session in the console → the
   client rejects the SID within seconds (back-channel logout).
8. **Broker**: a client publishes its BARE catalog (`products/list`);
   the IdP prefixes it with the service name from the verified client
   row, so `inventory.products.list` appears in the catalog already grantable.
   Granting it to a user is a console action. If the client later stops
   declaring a claim, the next sync retires it.

## 5. Operations

### Secrets rotation

| Secret | How |
| --- | --- |
| `OIDC_COOKIE_KEYS` | prepend new key, keep old as fallback, remove old next deploy |
| `OIDC_JWKS` | rotate via [11-jwks-rotation-runbook.md](./11-jwks-rotation-runbook.md); update the secret/env value and restart all replicas |
| `IDP_ADMIN_USERNAME` / `IDP_ADMIN_PASSWORD` | the env-admin identity (no DB row) — restart the IdP after changing |
| `BROKER_IDP_KEY` | coordinate with every service's SDK config (docs/04 rule 2) — bump and deploy together |
| TLS cert | managed on the outer gateway (not in this stack) |

### JWKS rotation

Follow [11-jwks-rotation-runbook.md](./11-jwks-rotation-runbook.md) —
`apps/idp-api/scripts/rotate-jwks.mjs` enforces the overlap window and prints
the updated `OIDC_JWKS` value; the guards refuse double-overlap and zero-key
states by design.

### Backups

- SQL Server database — that is the whole durable state. Back it up with the
  SQL Server tooling (`BACKUP DATABASE`) before maintenance.
- There is no JWKS volume: the keyset lives in the deployment environment
  (secret store). Losing it invalidates every outstanding token (acceptable
  disaster mode: all users re-login).

### Logs

`docker compose logs <service>`; the IdP logs JSON (pino). Security
events are also queryable via the console (Security page) and
`GET /api/security/events`.

## 6. Rollback

Images are immutable; `docker compose up -d` with a previous image tag
(the compose file builds `latest` — tag before deploying:
`docker tag idp-idp <registry>/idp:$(git rev-parse --short HEAD)`).
SQL Server schema changes are additive-only in practice (`db push` never
drops tables), so an older image against a newer schema is safe.

## 7. Known limits (v1)

- **The IdP process is stateless; the database is external.** All ephemeral
  state lives in Redis and is shared, so several replicas can serve any
  request: OIDC codes/grants/refresh tokens/sessions/interactions, the
  login-throttle counters, the revocation deny-list and the directory-sync
  lock. Durable data sits in the shared SQL Server configured by
  `DATABASE_URL`, so every replica sees the same users/grants/sessions
  registry.
- Replicas must share **`OIDC_COOKIE_KEYS` and `OIDC_JWKS`** as well as
  Redis: cookies signed by one replica must verify on another, and tokens
  minted by one must verify against the keys of the other. Give every replica
  the same `OIDC_JWKS` environment value.
- RabbitMQ is external and shared across services (not part of this compose
  stack); each service owns its own exchange (the IdP's is `idp`). For staging
  durability use a durable quorum queue setup — the iam.* envelopes are signed,
  so a lost message is a missed sync, not a security hole.
- No test or demo clients are seeded — register only the real services you
  integrate. Remove any leftover development clients from the Clients page
  before production use.
