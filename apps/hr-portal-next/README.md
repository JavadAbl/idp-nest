# @idp/hr-portal-next

A **dummy Next.js client app** for IdP integration testing: full OIDC login
(PKCE + resource indicator) and **action-claims sync tests** — the same
proving ground as `apps/inventory-demo`, but in the Next.js app-router
world with zero Nest/SDK dependencies.

## Why this exists

`inventory-demo` proves the NestJS + `@idp/iam-sdk` path. This app proves
the **framework-agnostic** path: any server-rendered app can integrate the
IdP with plain fetch + `jose`, using the same conventions the SDK encodes
(PKCE S256, `resource` indicator, `prompt=consent` for offline_access,
strict-rotation refresh, dot-boundary claim matching).

## What it does

| Route | Claim | Notes |
| --- | --- | --- |
| `GET /api/auth/login` | — | 302 → IdP `/oidc/auth` (PKCE + resource + prompt=consent) |
| `GET /api/auth/callback` | — | code → tokens (PKCE verified server-side), sets session cookie |
| `POST /api/auth/refresh` | — | strict-rotation refresh — **the claims-sync point** |
| `GET /api/auth/me` | any valid token | identity + claims[] + sid |
| `POST /api/auth/logout` | — | drops the session cookie |
| `GET /api/employees` | `hr.employees.list` | dummy roster |
| `POST /api/employees/update` | `hr.employees.update` | dummy update |

The home page (`/`) is the manual face of the same flow: sign in, see your
claims[], try the guarded buttons, hit refresh.

## The claims-sync test

```bash
# needs: IdP on :3000 (dev mode, seeded) and this app on :4100
npm run build -w @idp/hr-portal-next
npm run start -w @idp/hr-portal-next        # terminal 1
npm run start:prod -w @idp/idp-api          # terminal 2
node apps/hr-portal-next/scripts/claims-sync.mjs
```

The script does the whole journey with **real endpoints, no shortcuts**:
scripted OIDC login through the IdP's login form (PKCE, cookies, the
interaction 303-hop-chain), then:

1. fresh session carries **no** test claim; `GET /api/employees` → 403
2. admin grants `hr.employees.list` via the admin API
3. the **old** access token still has no claim (sync point is refresh, not magic)
4. `POST /api/auth/refresh` → new token **carries the claim**; route → 200
5. admin revokes the claim
6. next refresh → claim **gone**; route → 403 again

16 assertions. Exit 0 = the IdP's action-claims lifecycle works end-to-end
through a Next.js client.

## Configuration (`src/config.ts`)

Everything maps to seed data: OidcClient `hr-portal` (secret `hr-secret`,
namespace `hr`), resource `http://localhost:3000/rs/hr`, callback
`http://localhost:4100/api/auth/callback` (registered in the seed alongside
the original `/callback`).

| Env | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4100` | listen port |
| `IDP_ISSUER` | `http://localhost:3000` | **browser-facing** issuer — authorization redirects + the `iss`/`aud` values verified in tokens |
| `IDP_INTERNAL_ISSUER` | = `IDP_ISSUER` | **server-to-server** base for the token endpoint + JWKS (docker only, see below) |
| `IDP_RESOURCE` | `http://localhost:3000/rs/hr` | resource indicator (access-token `aud`) |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | `hr-portal` / `hr-secret` | seeded confidential client |
| `OIDC_REDIRECT_URI` | `http://localhost:4100/api/auth/callback` | must be in the seeded `redirectUris` |

## Run in Docker (dev stack)

The app ships a Dockerfile (repo-root build context, like the other apps)
and is a service in `compose.dev.yml`:

```bash
docker compose -f compose.dev.yml up -d --build hr-portal   # portal on :4100
npm run dev -w @idp/idp-api                                 # IdP on the HOST :3000
```

Then `http://localhost:4100` → sign in as `jdoe` / `domain-password-123`.
The claims-sync script runs unchanged from the host:
`node apps/hr-portal-next/scripts/claims-sync.mjs`.

**The URL split** — why `IDP_INTERNAL_ISSUER` exists: the browser must keep
seeing `localhost` (the seeded redirect URIs, resource indicator and the
token `iss` are all `http://localhost:3000/…`), but inside the container
`localhost` is the container's own loopback, not the host-run IdP. So
compose sets `IDP_INTERNAL_ISSUER=http://host.docker.internal:3000`
(`extra_hosts: host-gateway`) and only the server-side calls — code
exchange, refresh, JWKS fetch — use it. `iss`/`aud` verification always
uses the public `IDP_ISSUER`/`IDP_RESOURCE`. If the IdP ever moves into the
same compose file, point `IDP_INTERNAL_ISSUER` at `http://idp:3000`.

The image is the standalone Next bundle (`output: 'standalone'` in
`next.config.ts`, traced from the monorepo root) — `node server.js` on
:4100, no `node_modules` install in the runtime stage. Sessions are
in-memory, so a container restart logs everyone out (demo-grade by design).

## Implementation notes (the interesting bits)

- **Route-isolated module state**: Next bundles each route handler
  separately — a plain module-level `Map` is a *different instance per
  route*. The session/verifier stores are pinned on `globalThis`
  (`src/session.ts`).
- **JWKS**: `createRemoteJWKSet('<issuer>/oidc/jwks')` — the IdP serves the
  keyset under the oidc-provider mount, not `/jwks.json`.
- **Session storage is demo-grade** (in-memory, lost on restart) — same
  tradeoff as `inventory-demo`. A real app persists the token set against
  its own session store.
- **Token verification**: `jwtVerify` with `iss` + `aud: <resource>`;
  claims[] and sid are read from the access token payload
  (the IdP's `extraTokenClaims`).
