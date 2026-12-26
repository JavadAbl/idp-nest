# 07 — Project Structure Mapping

How the IdP maps onto this repo's template conventions (see `.agents/rules/nestjs-project-structure.mdc` and `nestjs-module-patterns.mdc`). The rules stay authoritative; this document is the plan for *which modules exist* inside that layout.

> **Path scope:** every `src/…` path below is relative to the IdP package root,
> `apps/idp-api/`. The repo is an npm-workspaces + Turborepo monorepo: `apps/*`
> are deployables. So `src/modules/` means `apps/idp-api/src/modules/`.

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
| Broker (RabbitMQ) | `src/common/infrastructure/broker/` | connection, IdP-owned topic exchange `idp`, publisher helper |
| LDAP client factory | `src/common/infrastructure/ldap/` | pooled `ldapts` client, LDAPS + CA validation |
| argon2 hashing | `src/common/utils/password.ts` | `hashPassword` / `verifyPassword` |
| `hasClaim()` | `src/common/utils/claims.ts` | mirror of the SDK's matcher, used by grants validation + admin effective-permission view |

## Config additions (`src/common/config/configs/`)

Following the template's `registerAs` + Joi pattern, each with its validation schema registered in `AppModule`:

| Config | Keys (draft) |
| --- | --- |
| `ldap.config.ts` | `LDAP_URL`, `LDAP_BIND_DN`, `LDAP_BIND_PASSWORD` (service account for searches), `LDAP_USER_BASE`, `LDAP_UPN_DOMAIN`, `LDAP_CA_CERT` |
| `redis.config.ts` | `REDIS_URL` |
| `broker.config.ts` | `BROKER_URL`, `BROKER_IDP_KEY` (exchange is the fixed constant `idp`) |
| `oidc.config.ts` | `OIDC_ISSUER` (e.g. `https://sso.corp.local`), `OIDC_COOKIE_KEYS`, `OIDC_TTL_ACCESS`, `OIDC_TTL_REFRESH`, `OIDC_JWKS` (JWKS JSON) |

`.env.example` gains the same keys with commented descriptions.

## Main bootstrap changes (`src/main.ts`)

- Mount `oidc-provider` under `/oidc` (Express middleware from the lib wiring) **before** the global `api` prefix routes; login interaction stays a normal Nest controller.
- Keep the template's helmet/compression/swagger/Pino setup untouched; Swagger documents the admin API only (the OIDC endpoints have their own discovery document at `/.well-known/openid-configuration`).

## Naming

Per the module-patterns rule, everything follows **domain + verb**: `userGetMany`, `grantCreate`, `sessionRevoke`, `claimCatalogApprove`. Repositories extend `Repository<'Model'>` from `base.repository.ts`; cross-module access goes through contracts + providers (`{ provide: ClaimsServiceContract, useClass: ... }`), never concrete services.

## Client integration surface

Client services integrate against a **specification**, not a shared package:
[docs/14 — External Client Integration](./14-external-client-integration.md)
documents the OIDC settings (PKCE, resource indicator, `prompt=consent`,
strict rotation) and the full RabbitMQ wire contract (exchange, queues,
canonical JSON, HMAC, payloads). Anything implementable with a standard OIDC
library and an AMQP client is in scope.

There is deliberately no in-repo client SDK and no in-repo client app:
services outside this repo are the consumers, they are not all TypeScript/Nest,
and each would otherwise pin a version of code they cannot see. External
services are hand-rolled against that contract.

## Dev environment

`docker-compose.yml` runs the whole stack (edge, IdP, admin console, Redis) against an external shared RabbitMQ broker (not bundled). A dev-only `compose.dev.yml` boots infrastructure only: Redis, RabbitMQ, and a **Samba AD DC** container (real LDAP/Kerberos behavior, seeded test users) so the full login flow is testable with the apps run locally via `npm run dev`, without touching production AD.
