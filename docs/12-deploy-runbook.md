# Deploy runbook — sso.corp.local (v1 Definition of Done, docs/09)

Target shape (`docker-compose.yml`):

```
            ┌──────────── edge nginx :443 (TLS) ────────────┐
            │  /.well-known/*          → idp:3000            │
            │  /api/* /oidc/*          → idp:3000            │
            │  /*                      → admin-web:80 (SPA)  │
            └──────────────┬───────────────────┬─────────────┘
                     ┌─────┴─────┐      ┌──────┴──────┐
                     │    idp    │      │  admin-web  │
                     │ (Nest +   │      │ (nginx +    │
                     │  oidc-    │      │  vite dist) │
                     │  provider)│      └─────────────┘
                     └──┬─────┬──┘
                ┌──────┴──┐ ┌─┴──────────┐
                │  redis  │ │  rabbitmq  │
                │ runtime │ │ iam.* bus  │
                │  state  │ │            │
                └─────────┘ └────────────┘
```

Durable data (users, grants, session registry, audit) is SQLite on the
`idp-data` volume (docs/06: the SQL layer holds only durable data; codes,
grants and rotated refresh-token families live in Redis; the iam.* broker
is RabbitMQ — production refuses the memory driver).

## 1. Prerequisites

- Docker Engine 24+ with the compose plugin, on a host reachable as
  `sso.corp.local` (DNS or /etc/hosts on the clients).
- A TLS certificate for `sso.corp.local` from the internal CA (staging:
  the self-signed one-liner in `deploy/edge.nginx.conf`).
- Run every command below **from the repo root** — compose builds the IdP from
  `apps/idp-api/Dockerfile` with the root as build context (the workspace
  lockfile lives there).

## 2. Configure

```bash
cp .env.production .env
# fill every <SET-ME> — compose refuses to boot while any required
# secret is unset (the :? expansions in docker-compose.yml are the guard)
mkdir -p deploy/certs
# place sso.corp.local.crt + .key there
```

## 3. First boot

```bash
docker compose up -d --build
docker compose exec idp npx prisma db seed     # admin + clients + catalog
docker compose logs -f idp                     # wait for "Nest application successfully started"
```

The IdP container's entrypoint runs `prisma db push` before starting, so
the schema is applied idempotently on every boot — no manual migration
step exists to forget.

The JWKS signing keyset is generated on first boot into the `idp-jwks`
volume if absent. For staging, generate it explicitly so you control when
it was born (rotation bookkeeping, docs/11):

```bash
docker compose exec idp node scripts/generate-jwks.mjs /app/jwks/jwks.json
docker compose restart idp
```

## 4. Verify (the Definition-of-Done checklist)

Run through this in order — each step proves one docs/09 exit criterion:

1. **Health**: `curl -k https://sso.corp.local/api/health` → `{"status":"ok"…}`
2. **Discovery at the issuer root**: `curl -k https://sso.corp.local/.well-known/openid-configuration`
   → 200 JSON whose `issuer` is `https://sso.corp.local` and whose
   `authorization_endpoint` / `token_endpoint` / `jwks_uri` are **https** under
   `/oidc/`. This is what standard OIDC clients call first; if it 404s or
   returns HTML, the edge is missing the `/.well-known/` route and no
   standards-based client will work. (`/oidc/.well-known/…` serves the same
   document.)
3. **JWKS**: `curl -k https://sso.corp.local/oidc/jwks` → JSON with an ES256 key
4. **Console OIDC login**: browser → `https://sso.corp.local/` → "Sign in
   with SSO" → admin credentials land you on Users.
5. **SSO moment**: log into the demo client, then the second client
   (hr-portal) — no second password prompt.
6. **Claims enforcement**: grant `inventory` to a user in the console →
   their next demo-client token carries it; revoke → gone.
7. **Revocation latency**: revoke a live session in the console → the
   demo client rejects the SID within seconds (back-channel logout).
8. **Broker**: the demo client publishes its BARE catalog (`products/list`) at
   startup; the IdP prefixes it with the service name from the verified client
   row, so `inventory.products.list` appears in the catalog already grantable.
   Granting it to a user is a console action. If the client later stops
   declaring a claim, the next sync retires it.

## 5. Operations

### Secrets rotation

| Secret | How |
| --- | --- |
| `OIDC_COOKIE_KEYS` | prepend new key, keep old as fallback, remove old next deploy |
| `IDP_ADMIN_USERNAME` / `IDP_ADMIN_PASSWORD` | the env-admin identity (no DB row) — restart the IdP after changing |
| `BROKER_IDP_KEY` | coordinate with every service's SDK config (docs/04 rule 2) — bump and deploy together |
| TLS cert | drop new files in `deploy/certs`, `docker compose restart edge` |

### JWKS rotation

Follow [11-jwks-rotation-runbook.md](./11-jwks-rotation-runbook.md) —
`scripts/rotate-jwks.mjs` enforces the overlap window; the guards refuse
double-overlap and zero-key states by design.

### Backups

- `idp-data` volume (SQLite) — that is the whole durable state. Stop the
  idp service (or use `sqlite3 .backup`) before copying.
- `idp-jwks` volume — losing it invalidates every outstanding token
  (acceptable disaster mode: all users re-login).

### Logs

`docker compose logs <service>`; the IdP logs JSON (pino). Security
events are also queryable via the console (Security page) and
`GET /api/security/events`.

## 6. Rollback

Images are immutable; `docker compose up -d` with a previous image tag
(the compose file builds `latest` — tag before deploying:
`docker tag idp-idp <registry>/idp:$(git rev-parse --short HEAD)`).
SQLite schema changes are additive-only in practice (`db push` never
drops tables), so an older image against a newer schema is safe.

## 7. Known limits (v1)

- **The IdP process is stateless; the SQLite file is not.** All ephemeral
  state lives in Redis and is shared, so several replicas can serve any
  request: OIDC codes/grants/refresh tokens/sessions/interactions, the
  login-throttle counters, the revocation deny-list and the directory-sync
  lock. Durable data still sits in SQLite on a volume, so a second replica
  would see its own users/grants/sessions registry. Horizontal scaling
  therefore needs the external-DB image (`Dockerfile.external-db`) —
  `prisma.provider.ts` must also be switched to the MSSQL adapter, which is
  already a dependency but currently commented out.
- Replicas must share **`OIDC_COOKIE_KEYS` and the JWKS keyset** as well as
  Redis: cookies signed by one replica must verify on another, and tokens
  minted by one must verify against the keys of the other. Mount the same
  `idp-jwks` volume into every replica.
- RabbitMQ is a single node; for staging durability use a
  durable quorum queue setup — the iam.* envelopes are signed, so a
  lost message is a missed sync, not a security hole.
- The seed's demo clients (`demo-service`, `hr-portal`) exist for the
  verification checklist — remove their rows before real production use.
