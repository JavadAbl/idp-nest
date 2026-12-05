# 07 — Project Structure Mapping

How the IdP maps onto this repo's template conventions (see `.agents/rules/nestjs-project-structure.mdc` and `nestjs-module-patterns.mdc`). The rules stay authoritative; this document is the plan for *which modules exist* inside that layout.

> **Path scope:** every `src/…` path below is relative to the IdP package root,
> `apps/idp-api/`. The repo is an npm-workspaces + Turborepo monorepo: `apps/*`
> are deployables, `libs/*` are shared packages (`libs/iam-sdk`). So
> `src/modules/` means `apps/idp-api/src/modules/`.

## New domain modules (`src/modules/`)

```
src/modules/
  identity/                       # who the user is (login-time)
    contracts/
      identity-source.contract.ts # abstract IdentitySourceContract (ad | local | future)
    controllers/
      login-interaction.controller.ts   # the single login page (oidc-provider interaction)
    services/
      identity-resolver.service.ts      # local-first, AD fallback
    providers/
      ad-identity-source.provider.ts    # ldapts bind + attribute lookup
      local-identity-source.provider.ts # argon2id verify + lockout counters
    identity.module.ts

  user/                            # exists in template — grows into canonical users + admin CRUD
    services/user.service.ts       # ensureCanonicalFromAd / findLocalByUsername / admin ops
    ...

  claims/                          # catalog + grants (authorization core)
    contracts/
      claims-service.contract.ts
    controllers/
      claim-catalog.controller.ts  # admin: approve/retire catalog entries
      grant.controller.ts          # admin: grant/revoke claims, effective-permissions view
    services/
      claims.service.ts
    consumers/
      catalog-sync.consumer.ts     # broker: iam.claims.catalog.sync (IdP owns the namespace prefix)
      # no grants consumer — services cannot grant (iam.user.claims.granted is denied)
    claims.module.ts

  session/                         # registry + revocation
    controllers/
      session.controller.ts        # admin: list active sessions, force logout
    services/
      session-registry.service.ts
      revocation.service.ts        # kills Redis state + publishes iam.session.revoked
    session.module.ts

  admin/                           # admin UI surface (users, clients, audit)
    controllers/ services/ ...
    admin.module.ts
```

## Common infrastructure (`src/common/`)

| Concern | Path | Notes |
| --- | --- | --- |
| oidc-provider wiring | `src/common/libs/oidc/` | "Libs wrap/configure an external package" — provider instance, Redis adapter, JWKS config, interaction routes mounted under `/oidc` |
| Redis client | `src/common/infrastructure/redis/` | `prisma.provider.ts` pattern: `redis.module.ts` + provider |
| Broker (RabbitMQ) | `src/common/infrastructure/broker/` | connection, topic exchange `iam`, publisher helper |
| LDAP client factory | `src/common/infrastructure/ldap/` | pooled `ldapts` client, LDAPS + CA validation |
| argon2 hashing | `src/common/utils/password.ts` | `hashPassword` / `verifyPassword` |
| `hasClaim()` | `src/common/utils/claims.ts` | mirror of the SDK's matcher, used by grants validation + admin effective-permission view |

## Config additions (`src/common/config/configs/`)

Following the template's `registerAs` + Joi pattern, each with its validation schema registered in `AppModule`:

| Config | Keys (draft) |
| --- | --- |
| `ldap.config.ts` | `LDAP_URL`, `LDAP_BIND_DN`, `LDAP_BIND_PASSWORD` (service account for searches), `LDAP_USER_BASE`, `LDAP_UPN_DOMAIN`, `LDAP_CA_CERT` |
| `redis.config.ts` | `REDIS_URL` |
| `broker.config.ts` | `BROKER_URL`, `BROKER_EXCHANGE` (default `iam`) |
| `oidc.config.ts` | `OIDC_ISSUER` (e.g. `https://sso.corp.local`), `OIDC_COOKIE_KEYS`, `OIDC_TTL_ACCESS`, `OIDC_TTL_REFRESH`, `OIDC_KEYS` (JWKS path) |

`.env.example` gains the same keys with commented descriptions.

## Main bootstrap changes (`src/main.ts`)

- Mount `oidc-provider` under `/oidc` (Express middleware from the lib wiring) **before** the global `api` prefix routes; login interaction stays a normal Nest controller.
- Keep the template's helmet/compression/swagger/Pino setup untouched; Swagger documents the admin API only (the OIDC endpoints have their own discovery document at `/.well-known/openid-configuration`).

## Naming

Per the module-patterns rule, everything follows **domain + verb**: `userGetMany`, `grantCreate`, `sessionRevoke`, `claimCatalogApprove`. Repositories extend `Repository<'Model'>` from `base.repository.ts`; cross-module access goes through contracts + providers (`{ provide: ClaimsServiceContract, useClass: ... }`), never concrete services.

## Shared SDK for client services

The guard SDK (`@RequireClaim()`, `hasClaim`, JWKS validation, deny-cache, back-channel logout controller, catalog publisher) lives in **`libs/iam-sdk`** inside this monorepo path (published to the internal registry later, consumed by every client service). It is deliberately dependency-light: `@nestjs/common`, `jose`, the broker client.

## Dev environment

`compose.yml` (template) stays for the app + DB. A dev-only `compose.dev.yml` adds: Redis, RabbitMQ, and a **Samba AD DC** container (real LDAP/Kerberos behavior, seeded test users) so the full login flow is testable without touching production AD.
