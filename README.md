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

## Stack

NestJS 12 · `oidc-provider` (certified OIDC core) · `ldapts` (AD over LDAPS) · Prisma 7 (SQLite dev / MSSQL prod, per template) · Redis (sessions, grants, deny-lists) · RabbitMQ (claims broker) · Pino logging · Swagger · Vitest.

## Status

**Planning phase** — this branch contains the template scaffold plus the design docs above. Implementation follows the roadmap in [docs/09-build-plan.md](./docs/09-build-plan.md), starting with Phase 1 (IdP core).

## Development

Follows the template's standard commands:

```bash
$ npm install

# development
$ npm run dev

# tests
$ npm run test
$ npm run test:e2e
```

See the template's original conventions under `.agents/rules/` (project structure & module patterns) — the IdP implementation follows them.
