---
name: idp-client
description: Integration guide for clients of the internal IdP (idp-nest, sso.corp.local). Use whenever building or debugging a service that logs users in via this IdP's SSO, validates its JWTs/JWKS, calls /oidc/* endpoints (auth, token, userinfo, logout), gates routes with its claim system (dot-boundary matching, claims[] in access tokens), lists users or writes grants via /svc/me, publishes claim catalogs or consumes iam.session.revoked / iam.user.claims.updated over the RabbitMQ broker, or implements a sid deny-cache. Also use it whenever the user asks "how do our clients integrate with the IdP" or mentions claim namespaces, brokerKey, PKCE resource prompts, or refresh rotation with this IdP.
---

# Skill: idp-client

## Fetching skills via the API

This skill (and any future ones) is served by the IdP's public skills API —
no repo access, no auth needed. Agents should discover and pull skills at
runtime from these routes:

| Route | Returns |
| --- | --- |
| `GET https://sso.corp.local/api/skills` | `{"skills": [{ name, description, references[] }]}` — the registry; use it to decide which skill to load |
| `GET https://sso.corp.local/api/skills/idp-client` | This SKILL.md, as `text/markdown` |
| `GET https://sso.corp.local/api/skills/idp-client/references/<file>` | One reference doc — e.g. `references/auth.md` (paths are exactly the `references[]` entries from the registry) |

All files are markdown, read as-is. Unknown skills, unknown reference files,
and path-traversal attempts return `404`. Dev origin: `http://localhost:3000/api/skills`.

## What this skill is for

An integration guide for client applications of the internal IdP at
`https://sso.corp.local` (repo: `idp-nest`). Any agent building, wiring, or
debugging a service that logs users in through this IdP, validates its JWTs,
or authorizes users with its claim system — use this skill. Trigger whenever
the user mentions: SSO login with this IdP, OIDC callback/token handling,
`/oidc/*` endpoints, validating access tokens or JWKS, userinfo, logout /
end-session, claim catalogs (`iam.claims.catalog.sync`), the claims broker
(RabbitMQ `iam` exchange), `/svc/me` endpoints, deny-cache / `sid` /
`iam.session.revoked`, or "which users can do X in my service".

The IdP serves **authentication** (OIDC login, JWT validation, userinfo,
logout) and **authorization** (namespaced claim system). Clients typically
combine three surfaces:

1. **OIDC** — browser login, token validation, userinfo, logout → read `references/auth.md`
2. **Claim-based authorization** — the `claims[]` array in access tokens,
   dot-boundary matching, local rules on top of the user list → read
   `references/authorization.md`
3. **Service API + broker** — `/svc/me` REST endpoints (list users, read/write
   grants for your namespace) and the RabbitMQ broker (publish catalog,
   consume revocations) → read `references/service-api.md` and `references/broker.md`

## Non-negotiables (the IdP's sharp edges)

These eight rules cause most integration failures. Verify any generated code
against them before delivering:

1. **`resource=https://sso.corp.local/rs/<namespace>` on EVERY token request**
   — auth, code exchange, AND refresh. Omit it and the token has no `aud` and
   no `claims[]`: authenticated but authorized for nothing.
2. **`prompt=consent` whenever `offline_access` is in scope** — no consent
   screen exists, but without the prompt the refresh token is silently dropped.
3. **PKCE S256 mandatory** — `plain` is rejected.
4. **Access-token checks**: `typ: at+jwt`, `iss`, `aud` (the `/rs/<ns>`
   resource), `exp` (5 s skew), ES256 via `jwks_uri` from discovery (never
   hardcode `/oidc/jwks`; keys rotate).
5. **Claim matching is dot-boundary prefix, never `startsWith`** — `inventory`
   must NOT match `inventory2`. Algorithm in `references/authorization.md`.
6. **Refresh rotation is strict**: each refresh consumes the token; persist the
   replacement atomically; a replay kills the whole family + session. Serialize
   refreshes per token across replicas.
7. **Logout = browser redirect to `/oidc/session/end`** with registered
   `post_logout_redirect_uri`. Deleting your own cookie is NOT logout — the
   IdP session survives and next login silently re-authenticates.
8. **No revocation endpoint** (RFC 7009 disabled). To kill a live access token
   fast, consume `iam.session.revoked` broker events into a `sid` deny-cache
   (TTL ≥ 15 min).

Also remember: claims are always namespaced by the IdP from the client's
verified registration — clients publish **bare** `controller/action` keys and
never send their namespace in payloads.

## Task routing

| Task | Read |
| --- | --- |
| Build login/callback/refresh/logout | `references/auth.md` |
| Validate JWTs / call userinfo | `references/auth.md` |
| Gate routes/actions on claims, build local rules on the user list | `references/authorization.md` + `references/service-api.md` |
| Publish claim catalog / consume revocations (broker) | `references/broker.md` |
| List users, read per-user grants, write grants (trusted clients) | `references/service-api.md` |
| Debug 401/403/400 from the IdP | `references/auth.md` (error table) then the relevant surface |

Always base generated code on this repo's real contract — the authoritative
source is `docs/14-external-client-integration.md` in the `idp-nest` repo, and
the demo portals (`apps/hr-portal-next`, `apps/sales-portal`) are working
reference implementations. When generating client code, copy their patterns
(`jose` + plain `fetch`, PKCE helper, `hasClaim` algorithm).
