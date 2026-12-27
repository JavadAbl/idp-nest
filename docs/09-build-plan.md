# 09 — Build Plan & Roadmap

Phased so that every phase ends with something demoable. Estimates assume one developer familiar with the template; halve them roughly with two.

## Phase 0 — Decisions & scaffolding (2–3 d)

- [ ] Confirm broker: **RabbitMQ** (default) vs Kafka if we already standardize on it.
- [ ] Confirm issuer domain (`https://sso.corp.local`), TLS plan, Redis/RabbitMQ hosts.
- [ ] Dev environment: `compose.dev.yml` with Redis + RabbitMQ + **Samba AD DC** (seeded users).
- [ ] Add config modules (`ldap`, `redis`, `broker`, `oidc`) with Joi schemas; extend `.env.example`.
- [ ] Prisma schema from [06](./06-data-model.md) + first migration; seed initial admin + demo client.

**Exit criteria:** `npm run dev` boots with all configs validated; Samba AD answers LDAPS binds.

## Phase 1 — IdP core: login works (2–3 w)

- [ ] `oidc-provider` mounted under `/oidc` with the Redis adapter; JWKS setup.
- [ ] `identity` module: resolver (local-first, AD fallback), AD source (`ldapts`), local source (argon2id + lockout).
- [ ] Canonical-user get-or-create on login; the single login page as an interaction route.
- [ ] Refresh tokens with rotation + reuse detection; short-TTL access JWTs (`sub`, `sid`, per-service `aud`).
- [ ] One **demo client service**: auth-code + PKCE round-trip, JWT validated locally, `/me` endpoint.

**Exit criteria:** AD user and admin-created local user each complete a full login round-trip against the demo client; second client logs in silently (the SSO moment).

## Phase 2 — Claims broker & admin grants (2 w)

- [ ] Broker consumers: catalog sync (pending → approved workflow) + user-claims binding events, with HMAC verification and namespace-ownership enforcement.
- [ ] `claims` module: catalog + grants services; `hasClaim`-based validation.
- [ ] Admin UI: users (create local, disable, reset, force-change), **grant tree** (service / controller / action), effective-permissions view, catalog approval.
- [x] AD groups: assign namespaces, roles, claims + active/disable (applied at login and sync).

**Exit criteria:** demo client's `@RequireClaim()` catalog appears in the admin tree; granting `inventory` to a user reflects in their next token; a broker-sent binding event lands correctly.

## Phase 3 — Shared SDK (`libs/iam-sdk`) (1–2 w)

- [ ] `@RequireClaim()` decorator + guard + `hasClaim` matcher (single source of truth).
- [ ] Catalog publisher (scans decorated routes at bootstrap, heartbeats).
- [ ] JWKS validation, `iam.session.revoked` deny-cache, `iam.user.claims.updated` cache flush.
- [ ] Back-channel logout controller.
- [ ] Integrate two real services with the SDK.

**Exit criteria:** a new service reaches "login + enforced claims" with config only — no bespoke auth code.

## Phase 4 — Sessions, revocation & hardening (2 w)

- [ ] Session registry view (who's online; IP/device/clients/last activity) with per-session and "everywhere" logout.
- [ ] Revocation flow end-to-end (Redis purge + broker event + deny-cache + failed refresh).
- [ ] Back-channel logout across services; front-channel fallback.
- [ ] Audit log surface in the admin UI; alerts for reuse-detection, lockouts, broker violations.
- [ ] Rate limiting on the login page; security review of [08](./08-security-considerations.md) checklist.

**Exit criteria:** admin revokes a live user → blocked in services within seconds; audit trail shows the whole story.

## Update 2026-11-29 — admin web console

The "admin web UI" open decision now has a Phase 1: `apps/admin-web` — a
React SPA consuming the admin API (see docs/10 for the shape and the smoke
results). The IdP itself stays API + Swagger only.

## Open decisions

| # | Question | Default leaning |
| --- | --- | --- |
| 1 | New actions under a `service`/`service.controller` wildcard grant: auto-covered or explicit approval per action? | **Auto-covered** (that's the point of wildcards), with the UI hint; per-service opt-in for stricter behavior |
| 2 | Catalog auto-approval for trusted services vs always-manual approval | Manual by default, auto-approval per service for first-party code |
| 3 | Instant-kill deny-list: default for all services or opt-in? | Opt-in per service (short TTL + events covers the rest) |
| 4 | Broker: RabbitMQ vs Kafka | RabbitMQ unless Kafka is already house standard |
| 5 | Self-service invites for local users | Defer; admin-created only in v1 (model ready) |

## Definition of done (v1)

All Phase 1–4 exit criteria plus: deployed on `sso.corp.local` behind TLS, runbook for JWKS rotation, seed data for a second demo client, and the [01](./01-vision-and-goals.md) success criteria demonstrated end-to-end on the staging domain.
