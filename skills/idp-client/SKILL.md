---
name: idp-client
description: ENTRY POINT for integrating with the internal IdP (idp-nest, sso.corp.local). Load this first whenever building or debugging a service that logs users in via the IdP's SSO, validates its JWTs, or authorizes users with its claim system. It is an abstract and a router: it maps the task to one of the four sub-skills (idp-auth, idp-authorization, idp-broker, idp-svc-api) and carries the cross-cutting rules that apply to every integration. Trigger on: SSO login, OIDC callback/token handling, /oidc/* endpoints, JWT/JWKS validation, userinfo, logout/end-session, claims/catalog/dot-boundary matching, /svc/me endpoints, brokerKey, deny-cache/sid/iam.session.revoked, or "how do our clients integrate with the IdP".
---

# Skill: idp-client — entry point

This is the **head** of the IdP client skill family. It stays abstract: what
the IdP is, which sub-skill covers which task, and the handful of rules that
cut across every sub-skill. Detailed how-to lives in the four sub-skills —
load only the one the task needs.

The IdP at `https://sso.corp.local` serves clients on two
independent surfaces:

- **Authentication** — standard OIDC: browser login with PKCE, JWTs you
  validate yourself, userinfo, logout.
- **Authorization** — a namespaced claim system: granted claims travel in
  the access token, rules are the client's own.

## Fetching skills via the API

All skills in this family are served by the IdP's public skills API — no repo
access, no auth. The same URLs serve a rendered documentation site to browsers
and the raw markdown files to agents:

| Route | Returns |
| --- | --- |
| `GET /api/skills` | Documentation index (HTML for browsers; JSON `{"skills": [{ name, description, references[] }]}` with `Accept: application/json` or `?format=json`) |
| `GET /api/skills/<name>` | That skill's SKILL.md as `text/markdown` (the agent file version); rendered HTML docs page for browsers or `?format=html` |
| `GET /api/skills/<name>.md` | Raw SKILL.md, always — even from a browser |
| `GET /api/skills/<name>/references/<file>` | A reference doc inside the skill |

Dev origin: `http://localhost:3000/api/skills` (browse it like a normal docs
site). Unknown names and traversal attempts return `404`.

## Router — pick your sub-skill

| If the task is… | Load |
| --- | --- |
| Login flow, callback, code exchange, refresh, logout | `idp-auth` |
| Validating access tokens / id_tokens, JWKS, userinfo | `idp-auth` |
| Gating routes/actions on claims, hasClaim, local rules on the user list | `idp-authorization` |
| The deny-cache / fast revocation via broker events | `idp-broker` |
| Publishing the claim catalog, broker signing/canonical JSON | `idp-broker` |
| Listing users, reading one user's grants, trusted-client grant writes, namespace-scoped role management | `idp-svc-api` |
| Debugging a 401/403/400 from the IdP | `idp-auth` (error table), then the surface involved |

Load a sub-skill with the routes above. When the task spans several — e.g.
wiring a full client (login + claims + broker) — fetch them all; each is
self-contained.

## The two surfaces in one paragraph each

**Authentication** (→ `idp-auth`): authorization-code flow with mandatory
PKCE S256; `resource=https://sso.corp.local/rs/<namespace>` must ride on
every token request; access tokens are ES256 JWTs (`typ: at+jwt`) validated
against the discovery JWKS; refresh rotation is strict; logout is a browser
redirect to `/oidc/session/end` — deleting your own cookie is not logout.

**Authorization** (→ `idp-authorization`, `idp-svc-api`, `idp-broker`): the
access token carries `claims[]` — the user's grants in your namespace,
matched by dot-boundary prefix. The IdP is deliberately not a policy
engine: pull the user list via `/api/svc/me/users`, keep grants fresh, and
apply local rules in your own environment. Trusted clients can also write
grants and manage roles for their own namespace over REST; the catalog is
published over the RabbitMQ broker; revocations arrive as broker events for
the deny-cache.

## Cross-cutting rules (apply to every sub-skill)

1. **`resource=https://sso.corp.local/rs/<namespace>` on every token
   request** — auth, code exchange, AND refresh. Without it the token has no
   `aud` and no `claims[]`: authenticated but authorized for nothing.
2. **`prompt=consent` whenever `offline_access` is scoped** — no consent
   screen exists, but without the prompt the refresh token is silently
   dropped.
3. **PKCE S256 mandatory** — `plain` is rejected.
4. **Issuer exact string**: `https://sso.corp.local`, no trailing slash.
   Resolve endpoints and `jwks_uri` from discovery; never hardcode paths.
5. **Claims are namespaced by the IdP** from your verified registration —
   you publish bare `controller/action` keys and never send your namespace.
6. **No revocation endpoint** (RFC 7009 disabled) — end-session or the
   broker's `iam.session.revoked` into a `sid` deny-cache instead.
7. **The skills are the contract**: each sub-skill is self-contained and
   normative for clients; the public Swagger at `/docs` is the live reference
   for the Service API surface. If a skill and the live API disagree, the API
   wins — report the discrepancy so the skill can be corrected.
8. **Namespace membership gates login** — a user must hold your client's
   serviceNamespace (assigned by an IdP admin) or the login page refuses
   them; the client cannot grant memberships through `/svc/me`. Trusted
   clients can create local users in their own namespace and change local
   users' passwords where the user holds their namespace (see `idp-svc-api`).
