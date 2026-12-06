# @idp/sales-portal

A **dummy Next.js client app** for IdP integration testing — a direct clone
of `apps/hr-portal-next` against the `sales` namespace, giving the IdP a
**second test client** (hr-portal stays on :4100, this one on :4200). Same
full OIDC login (PKCE + resource indicator) and **action-claims sync
tests**, zero Nest/SDK dependencies.

## Why this exists

`hr-portal-next` proves the framework-agnostic integration path. This clone
proves it is **repeatable**: a second, independent client with its own
namespace, secrets and callbacks can be wired up with config only — and it
gives the admin console two simultaneous online clients to exercise
(sessions grouped per user with per-client badges, grants in two
namespaces, etc.).

## What it does

| Route | Claim | Notes |
| --- | --- | --- |
| `GET /api/auth/login` | — | 302 → IdP `/oidc/auth` (PKCE + resource + prompt=consent) |
| `GET /api/auth/callback` | — | code → tokens (PKCE verified server-side), sets session cookie |
| `POST /api/auth/refresh` | — | strict-rotation refresh — **the claims-sync point** |
| `GET /api/auth/me` | any valid token | identity + claims[] + sid |
| `POST /api/auth/logout` | — | drops the session cookie |
| `GET /api/deals` | `sales.deals.list` | dummy pipeline |
| `POST /api/deals/update` | `sales.deals.update` | dummy update |
| `POST /api/deals/close` | `sales.deals.close` | dummy close |

The home page (`/`) is the manual face of the same flow: sign in, see your
claims[], try the guarded buttons, hit refresh.

## The claims-sync test

```bash
# needs: IdP on :3000 (dev mode, seeded) and this app on :4200
npm run build -w @idp/sales-portal
npm run start -w @idp/sales-portal            # terminal 1
npm run start:prod -w @idp/idp-api            # terminal 2
node apps/sales-portal/scripts/claims-sync.mjs
```

The script does the whole journey with **real endpoints, no shortcuts**:
scripted OIDC login through the IdP's login form (PKCE, cookies, the
interaction 303-hop-chain), then:

1. fresh session carries **no** test claim; `GET /api/deals` → 403
2. admin grants `sales.deals.list` via the admin API
3. the **old** access token still has no claim (sync point is refresh, not magic)
4. `POST /api/auth/refresh` → new token **carries the claim**; route → 200
5. admin revokes the claim
6. next refresh → claim **gone**; route → 403 again

Exit 0 = the IdP's action-claims lifecycle works end-to-end through a
second, independent Next.js client.

## Configuration (`src/config.ts`)

Everything maps to seed data: OidcClient `sales-portal` (secret
`sales-secret`, namespace `sales`), resource
`http://localhost:3000/rs/sales`, callback
`http://localhost:4200/api/auth/callback`.

| Env | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4200` | listen port |
| `IDP_ISSUER` | `http://localhost:3000` | **browser-facing** issuer — authorization redirects + the `iss`/`aud` values verified in tokens |
| `IDP_INTERNAL_ISSUER` | = `IDP_ISSUER` | **server-to-server** base for the token endpoint + JWKS (docker only, see below) |
| `IDP_RESOURCE` | `http://localhost:3000/rs/sales` | resource indicator (access-token `aud`) |
| `OIDC_CLIENT_ID` / `OIDC_CLIENT_SECRET` | `sales-portal` / `sales-secret` | seeded confidential client |
| `OIDC_REDIRECT_URI` | `http://localhost:4200/api/auth/callback` | must be in the seeded `redirectUris` |

## Run in Docker (dev stack)

The app ships a Dockerfile (repo-root build context, like the other apps)
and is a service in `compose.dev.yml`:

```bash
docker compose -f compose.dev.yml up -d --build sales-portal  # portal on :4200
npm run dev -w @idp/idp-api                                   # IdP on the HOST :3000
```
