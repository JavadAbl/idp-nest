# 02 — Architecture Overview

## Bird's-eye view

```
                          ┌───────────────────────────────────────────────┐
                          │              AUTH SERVICE (IdP)                │
                          │  NestJS (this repo)                            │
                          │  ├─ oidc-provider        certified OIDC core   │
                          │  ├─ /login interaction   custom login page    │
                          │  ├─ Identity Resolver    AD | local | (future) │
                          │  ├─ Claims Broker        event consumer       │
                          │  ├─ Grants service       claim→user bindings  │
                          │  ├─ Session registry     who's online, kill   │
                          │  └─ Admin UI             users, grants, audit │
                          └────────┬──────────────────────┬───────────────┘
                                   │ LDAPS bind           │ consume/publish
                            ┌──────▼──────┐        ┌──────▼──────┐
                            │  AD / DC    │        │  Broker      │
                            │ users,grps  │        │  RabbitMQ    │
                            └─────────────┘        └──────▲──────┘
                                                          │ catalog sync + binding events
   ┌───────────────┐  ① redirect to IdP (auth code+PKCE)  │
   │ Service A     │ ─────────────────────────────────►   │
   │ (NestJS)      │ ④ JWT access token w/ claims         │
   │  @RequireClaim│ ◄─────────────────────────────────   │
   └───────────────┘                                       │
   ┌───────────────┐        same single login page         │
   │ Service B, C… │                                       │
   └───────────────┘                                       │
```

**Storage** — Prisma on SQL Server (`@prisma/adapter-mssql`) for durable data: canonical users, local credentials, OIDC clients, claims catalog, grants, sessions registry, audit log. **Redis** for `oidc-provider` runtime state (grants, codes, token material) and revocation deny-lists.

## Login flow (the "Google" experience)

1. User opens `https://service-a.corp.local`; not authenticated → service redirects to `https://sso.corp.local/oidc/auth?client_id=service-a&...` (Authorization Code + PKCE).
2. IdP session cookie already present? → skip to step 6 (this is the silent SSO).
3. IdP shows **the single login page**. User types username/password.
4. **Identity Resolver** picks the source: exact local user → verify argon2id; otherwise → LDAPS bind to AD (`user@corp.local`), then read attributes (`objectSid`, `memberOf`, mail, displayName).
5. IdP resolves/creates the **canonical user** (keyed by AD `objectSid` or local UUID) and opens an IdP session (cookie, Redis-backed).
6. Authorization code is issued; user is redirected back to service-a.
7. Service-a exchanges the code for tokens: `access_token` (JWT, audience = service-a, contains the user's claims for service-a), `id_token`, `refresh_token`.
8. Service-a validates the JWT locally against the IdP's JWKS endpoint — **no network call per request** — and enforces claims with the shared guard.

Full details: identity sources in [03](./03-identity-sources.md), claims/JWT in [04](./04-claims-and-authorization-model.md), token lifecycle in [05](./05-sessions-tokens-and-revocation.md).

## Responsibility split

The IdP is the single source of truth for *who the user is* and *what they are allowed to do*; services are pure enforcers.

| Concern | Owner |
| --- | --- |
| Verify userpass (AD bind / argon2id), user lifecycle | IdP |
| OIDC protocol (code, PKCE, JWKS, refresh, logout) | IdP (`oidc-provider`) |
| Claims catalog (from services) + grant store + admin UI | IdP |
| Putting `claims` into per-service JWTs | IdP |
| Matching `service.controller.action` against granted claims | **Service guard** (shared SDK) |
| Refresh rotation, reuse detection, revocation, session registry | IdP |
| Reacting to `iam.session.revoked` (deny-cache) | Service (shared SDK) |

## Technology choices & rationale

| Choice | Why |
| --- | --- |
| NestJS 12 (this template) | Team conventions, module pattern, DI; template already gives config validation, Prisma, Pino, Swagger, Docker, tests. |
| `oidc-provider` (panva) | Certified OIDC implementation. We never hand-roll the protocol — that path produces token-revocation, clock-skew, SLO and MFA bugs. We customize via its interaction/config API. |
| `ldapts` | Modern maintained LDAP client for the AD bind; LDAPS with cert validation. |
| Redis | **Required, no in-memory fallback.** `oidc-provider` adapter for grants/codes/tokens/sessions/interactions, login-throttle counters, the revocation deny-list shared with services, and the directory-sync lock. Because all of it is shared, any IdP replica can serve any request. |
| RabbitMQ as broker | Battle-tested, easy routing (topic exchange `idp`), matches team ops skills. (Kafka acceptable if we standardize on it later — event schemas stay identical.) |
| argon2id | Current standard for local password hashing. |
| JWT access tokens (self-contained) | Services validate offline via JWKS; per-resource audience keeps tokens small and private to each service. |

## Deployment shape

- `sso.corp.local` — the IdP (this repo), behind TLS; the full stack runs via `docker-compose.yml` (edge nginx + IdP + admin console + Redis); dev infrastructure via `compose.dev.yml`.
- Redis runs as a sidecar service; RabbitMQ is an external shared broker (the IdP owns exchange `idp`); Prisma against SQL Server via `@prisma/adapter-mssql`.
- Each client service holds: its OIDC client credentials, the IdP JWKS URL, and the shared guard SDK.

For local development, a **Samba AD DC container** can stand in for real AD (real LDAP + Kerberos behavior), so no production domain controller is touched while building.
