---
name: idp-svc-api
description: The client service API of the internal IdP: /api/svc/me endpoints guarded by client HTTP Basic — list namespace users, read your approved claim catalog, read one user grants with provenance, and (trusted clients only) replace-exact grant writes. Sub-skill of idp-client; load it when pulling the user list for local rules or automating grants.
---

# Service API — `/svc/me`

REST surface for clients, guarded by **HTTP Basic `clientId:clientSecret` over
TLS** (same pair as `client_secret_basic`; constant-time secret compare; the
namespace is always derived from the DB row, never from request input). A
public Swagger of exactly this API is at `GET /docs`.

Controller: `apps/idp-api/src/modules/svc/controllers/service-api.controller.ts`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/svc/me/users` | List namespace members (paginated) |
| GET | `/api/svc/me/catalog` | Your approved claim catalog |
| GET | `/api/svc/me/users/:userId/claims` | One user's grants (your namespace) |
| POST | `/api/svc/me/users/:userId/claims` | **Trusted clients only**: replace-exact grant set |

## GET /api/svc/me/users

Query: `page`, `pageSize` (≤ 100). Response:
```json
{ "totalCount": 42, "page": 1, "pageSize": 20,
  "items": [ { "id": "…", "username": "jdoe", "email": "jdoe@corp.local",
              "displayName": "Jane Doe", "source": "ad", "status": "active", "memberSince": "…" } ] }
```
This is the user list a client pulls to build its **local rules** (map to
local roles, add constraints, store in its own DB). `status` reflects admin
intent; an AD-disabled user additionally has `adEnabled=false` — treat both
as "not allowed".

## GET /api/svc/me/catalog

Your own **approved** catalog entries (namespace-prefixed):
`{ namespace, count, entries: [{ key, title, controller, action, declaredAt }] }`.
Catalog is **published via the broker**, not REST — this endpoint is read-only
(the `idp-broker` skill for publishing).

## GET /api/svc/me/users/:userId/claims

Response: `{ userId, username, displayName, status, claims: [{ claimKey,
grantedBy, reason, createdAt }] }` — own-namespace claims only; role-sourced
keys carry `grantedBy: "role:<name>"`. A non-member user returns **401** (no
existence oracle). Use this for the exact grant state (provenance included)
when building local rules, rather than parsing tokens.

## POST /api/svc/me/users/:userId/claims

**Trusted clients only** — the flag is granted by an admin in the console and
can never be self-assigned. Untrusted → 403.

Body: `{ "claims": ["inventory.products.list", "inventory.reports.export"] }`.
Semantics: **replace-exact** — the set you send becomes the user's complete
grant set **within your namespace** (other namespaces untouched). Response:
`{ userId, added, removed, kept }`. Provenance recorded as `svc:<clientId>`.

Guardrails (enforced server-side, `claims.service.ts`):
- keys must be your namespace's + approved-catalog leaves only → else 400
- target must hold namespace membership and be `active` → else 404

Use this to automate onboarding (e.g. "every new `products/list` user also
gets `products/view`") without console clicks. For ad-hoc grants the admin
console remains the primary path; `iam.user.claims.granted` over the broker
is **denied by policy**.
