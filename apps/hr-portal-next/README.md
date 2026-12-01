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
