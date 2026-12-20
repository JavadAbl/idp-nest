# idp-nest — Central SSO Identity Provider

A custom, self-hosted **OpenID Connect (OIDC) Identity Provider** for our service ecosystem, built on [NestJS](https://nestjs.com) on top of the team's `template-nestjs` scaffold.

- **One login page for all services** (the "Google login" experience): users sign in once and get silent SSO into every registered service.
- **Two identity sources**: Windows **Active Directory** users (verified via LDAP bind) and **local/custom users** created by IdP admins (argon2id-stored credentials).
- **Central authorization**: a **claims broker**. Services publish their action catalog (`service.controller.action`); the IdP admin grants claims to users at three levels (service / controller / action); the IdP embeds the granted claims in per-service JWTs.
- **Session control**: refresh-token rotation with reuse detection, admin revocation ("force logout"), and a logged-in-users registry.

## Documentation

All planning and design material lives in [`docs/`](./docs):

| Doc | What's inside |
| --- | --- |
| [01 — Vision & Goals](./docs/01-vision-and-goals.md) | Problem, scope, non-goals, success criteria |
| [02 — Architecture Overview](./docs/02-architecture-overview.md) | Components, login flow, responsibility split, tech choices |
| [03 — Identity Sources](./docs/03-identity-sources.md) | AD via LDAP + local users, canonical user model, login resolution |
| [04 — Claims & Authorization Model](./docs/04-claims-and-authorization-model.md) | Claim format, hierarchy & matching, broker events, JWT shape, guard SDK |
| [05 — Sessions, Tokens & Revocation](./docs/05-sessions-tokens-and-revocation.md) | Refresh rotation, session registry, revocation & logout flows |
| [06 — Data Model (Prisma)](./docs/06-data-model.md) | Prisma schema plan mapped to this template's Prisma 7 setup |
| [07 — Project Structure Mapping](./docs/07-project-structure-mapping.md) | How IdP modules map onto the template's folder/layout conventions |
| [08 — Security Considerations](./docs/08-security-considerations.md) | Threats and mandatory mitigations |
| [09 — Build Plan & Roadmap](./docs/09-build-plan.md) | Phases, deliverables, estimates, open decisions |
| [10 — Implementation Status](./docs/10-implementation-status.md) | What actually shipped, per phase, with test evidence |
| [11 — JWKS Rotation Runbook](./docs/11-jwks-rotation-runbook.md) | Signing-key rotation: overlap window, executable script |
| [12 — Deploy Runbook](./docs/12-deploy-runbook.md) | docker-compose stack, first boot, verification checklist |
| [13 — Running the Stack](./docs/13-running-the-stack.md) | Dev & prod: backend, frontend, demo — commands, env, credentials |
| [15 — Admin Console UI Redesign Plan](./docs/15-admin-console-ui-redesign-plan.md) | Pro admin dashboard redesign: goals, component architecture, per-page conversion plan |
| [16 — Admin Console MUI Migration Plan](./docs/16-admin-console-mui-migration-plan.md) | daisyUI → MUI v9 migration: palette capture, Tailwind var bridge, per-phase component/page conversions |

## Stack

NestJS 12 · `oidc-provider` (certified OIDC core) · `ldapts` (AD over LDAPS) · Prisma 7 (SQL Server via `@prisma/adapter-mssql`) · Redis (sessions, grants, deny-lists) · RabbitMQ (claims broker) · Pino logging · Swagger · Vitest.

## Status

**Implemented — v1 complete (Phases 1–4, incl. exit criteria).** The IdP core, shared SDK (`libs/iam-sdk`), admin console (`apps/admin-web`), sessions/revocation/hardening and the deployment packaging are done. Current state and per-phase deliverables: [docs/10-implementation-status.md](./docs/10-implementation-status.md).

## Monorepo layout

npm workspaces + [Turborepo](https://turborepo.com). One install, one lockfile, cached and
dependency-ordered tasks.

```
apps/idp-api        the IdP itself — NestJS API (/api, /oidc, /interaction) + Prisma
apps/admin-web      React admin console (Vite)
apps/inventory-demo demo client service on @idp/iam-sdk
libs/iam-sdk        shared client-service SDK
scripts/            repo-level tooling (admin client generation, smoke drivers)
```

Common tasks (run from the repo root):

```bash
npm run build      # turbo: iam-sdk → idp-api → inventory-demo, plus admin-web
npm test           # unit suites (IdP + SDK)
npm run test:e2e   # e2e suites (IdP + demo)
npm run lint       # oxlint across all packages
npm run dev        # all dev servers in parallel
```

Scope any task to one package with turbo filters, e.g.
`npx turbo run build --filter=@idp/idp-api`.

## Running it

Backend, frontend, demo service — dev and prod, with env setup, seeded
credentials and failure modes — is documented once in
[docs/13-running-the-stack.md](./docs/13-running-the-stack.md).

Quickstart (dev):

```bash
$ cp apps/idp-api/.env.example apps/idp-api/.env
$ docker compose -f compose.dev.yml up -d     # Redis, RabbitMQ, Samba AD DC
$ npm install
$ npm run db:push && npm run prisma:generate && npm run db:seed
$ node apps/idp-api/scripts/generate-jwks.mjs apps/idp-api/jwks.json
$ npm run dev -w @idp/idp-api          # IdP on :3000
$ npm run dev -w admin-web             # console on :5173
```

Dev config lives with the app package (`apps/idp-api/.env`) so the cwd-relative
`jwks.json` and `logs/` resolve inside it. Durable data lives in SQL Server, configured
through `DATABASE_URL` in that file. The same `apps/idp-api/.env` is the only
env file: `docker-compose.yml` loads it via `env_file` for the full stack,
and `compose.dev.yml` boots infrastructure only for `npm run dev`.

Production (docker-compose): [docs/12-deploy-runbook.md](./docs/12-deploy-runbook.md).

See the template's original conventions under `.agents/rules/` (project structure & module patterns) — the IdP implementation follows them.
