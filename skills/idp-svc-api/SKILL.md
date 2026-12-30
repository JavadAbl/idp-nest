---
name: idp-svc-api
description: The client service API of the internal IdP: /api/svc/me endpoints guarded by client HTTP Basic — list namespace users, read your approved claim catalog, read one user grants with provenance, and (trusted clients only) replace-exact grant writes plus namespace-scoped role CRUD and assignment, local user creation and password changes. Sub-skill of idp-client; load it when pulling the user list for local rules or automating grants, roles and user onboarding.
---

# Service API — `/svc/me`

REST surface for clients, guarded by **HTTP Basic `clientId:clientSecret` over
TLS** (same pair as `client_secret_basic`; constant-time secret compare; the
namespace is always derived from the DB row, never from request input). A
public Swagger of exactly this API is at `GET /docs`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/svc/me/users` | List namespace members (paginated) |
| GET | `/api/svc/me/catalog` | Your approved claim catalog |
| GET | `/api/svc/me/users/:userId/claims` | One user's grants (your namespace) |
| GET | `/api/svc/me/users/:userId/roles` | One related user's roles (your namespace) |
| GET | `/api/svc/me/roles` | Your namespace's roles |
| POST | `/api/svc/me/users/:userId/claims` | **Trusted clients only**: replace-exact grant set |
| POST | `/api/svc/me/users` | **Trusted clients only**: create a local user bound to your namespace |
| PATCH | `/api/svc/me/users/:userId/password` | **Trusted clients only**: change a related local user's password |
| PATCH | `/api/svc/me/users/:userId/status` | **Trusted clients only**: disable/re-enable a related user in your namespace only |
| POST | `/api/svc/me/roles` | **Trusted clients only**: create a role in your namespace |
| PATCH | `/api/svc/me/roles/:roleId` | **Trusted clients only**: edit a role in your namespace |
| DELETE | `/api/svc/me/roles/:roleId` | **Trusted clients only**: delete a role in your namespace |
| POST | `/api/svc/me/roles/:roleId/assign` | **Trusted clients only**: assign a role to related users |
| DELETE | `/api/svc/me/roles/:roleId/assign/:userId` | **Trusted clients only**: unassign one related user |

## Shared get-many contract

Collection GET endpoints use these query parameters:

```ts
type GetManyQuery = {
  page?: number;       // 1-based, default 1
  pageSize?: number;   // default 10, maximum 100
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  search?: string;
};
```

Their response model is:

```ts
type GetManyResponse<T> = {
  totalCount: number;
  items: T[];
};
```

The item type is endpoint-specific. Detail GET routes return one resource
object rather than this envelope.

Validation (strict): `page` must be an integer ≥ 1, `pageSize` an integer
between 1 and 100, and `sortBy` one of the endpoint's sortable fields listed
below. Anything else returns **400** — unknown `sortBy` values are not
silently ignored. `search` is supported on every endpoint that lists one.

## GET /api/svc/me/users

Query: `page`, `pageSize` (≤ 100), optional `sortBy`, `sortOrder` (`asc` or
`desc`), and `search`. `sortBy` accepts the underlying membership columns:
`userId`, `service`, `status`, `createdAt`, `assignedBy` (not the view names
in the JSON response — `memberSince` maps to `createdAt`, and `username` /
`displayName` are not sortable here). The response uses the shared get-many envelope:
```json
{ "totalCount": 42,
  "items": [ { "id": "…", "username": "jdoe", "email": "jdoe@corp.local",
              "displayName": "Jane Doe", "source": "ad", "status": "active",
              "adEnabled": true, "namespaceStatus": "active",
              "effectiveStatus": "active", "memberSince": "…" } ] }
```
This is the user list a client pulls to build its **local rules** (map to
local roles, add constraints, store in its own DB). `status` reflects admin
intent; `adEnabled` reflects the last directory sync (`false` for an
AD-disabled or vanished account); `namespaceStatus` is this client's own
membership status. Treat a user as allowed only when
`status === "active"` AND `adEnabled !== false` AND
`namespaceStatus === "active"` (i.e. `effectiveStatus === "active"`).

## GET /api/svc/me/catalog

Query: `page`, `pageSize` (≤ 100), optional `sortBy`, `sortOrder`, and `search`.
`sortBy` accepts `key`, `title`, `controller`, `action`, `syncedAt`.
Response: `{ totalCount, items: [{ key, title, controller, action, declaredAt }] }`
for your own **approved** catalog entries (namespace-prefixed).
Catalog is **published via the broker**, not REST — this endpoint is read-only
(the `idp-broker` skill for publishing).

## GET /api/svc/me/users/:userId/claims

Response: `{ userId, username, displayName, status, namespaceStatus, claims:
[{ claimKey, grantedBy, reason, createdAt }] }` — own-namespace claims only;
role-sourced keys carry `grantedBy: "role:<name>"`. A non-member user returns
**401** (no existence oracle). Use this for the exact grant state (provenance
included) when building local rules, rather than parsing tokens. Note the
response does not include `adEnabled`; take that from the user list.

## POST /api/svc/me/users/:userId/claims

**Trusted clients only** — the flag is granted by an admin in the console and
can never be self-assigned. Untrusted → 403.

Body: `{ "claims": ["inventory.products.list", "inventory.reports.export"] }`.
Semantics: **replace-exact** — the set you send becomes the user's complete
grant set **within your namespace** (other namespaces untouched). Response:
`{ userId, added, removed, kept }`. Provenance recorded as `svc:<clientId>`.

Guardrails (enforced server-side):
- keys must be your namespace's + approved-catalog leaves only → else 400
- target must hold namespace membership and be `active` → else 404

Use this to automate onboarding (e.g. "every new `products/list` user also
gets `products/view`") without console clicks. For ad-hoc grants the admin
console remains the primary path; `iam.user.claims.granted` over the broker
is **denied by policy**.

## Users (trusted user management)

**Trusted clients only** — untrusted → 403. The namespace is always derived
from the authenticated client row, never from the request body.

- `POST /api/svc/me/users` — body `{ "username", "password", "email?",
  "displayName?" }` (username 3–100, password 10–128, valid email). Creates
  a **local** user with a permanent initial password and **exactly** your
  `serviceNamespace` membership. The stored username is namespaced as
  `<serviceNamespace>_<username>` (e.g. namespace `sales` + `admin` →
  `sales_admin`; an already-prefixed username is not doubled). `201` returns
  `{ id, username, email, displayName, source, status, namespaces }`.
  Duplicate username → `409`. Cannot set other namespaces or any other field.
- `PATCH /api/svc/me/users/:userId/password` — body `{ "password" }`
  (10–128). Changes a **local** user's password permanently (resets lockout).
  The target must hold your namespace: unknown and non-member ids both return
  `404` with the same message (no existence oracle). AD users → `409` (the
  password is managed in AD). Any trusted client whose namespace the user
  holds may change it (including namespaces shared with another client or
  the admin console).
- `PATCH /api/svc/me/users/:userId/status` — body `{ "status": "active" |
  "disabled" }`. Sets ONLY your namespace's membership status; other
  namespaces and the global `User.status` are untouched. Returns `{ userId,
  namespace, status }`; unknown/non-member → `404` (same message). Global/AD
  disable always wins — enabling a membership never overrides
  `status="disabled"` or `adEnabled=false`, and a user disabled in every held
  namespace behaves like a globally disabled user.

Only the console admin can edit other profile fields, the global status, or
namespaces after creation. Membership after creation remains console-only;
the per-namespace status endpoint does not change membership.

## Roles (namespace-scoped)

A role is a named, reusable collection of claims bound to a single namespace.
Trusted clients manage roles only inside their own namespace —
the namespace is derived from the authenticated client row, never from
request input.

- `GET /api/svc/me/roles` — queryable get-many response for roles in your
  namespace. Query: `page`, `pageSize` (≤ 100), optional `sortBy`, `sortOrder`,
  and `search`. `sortBy` accepts `id`, `name`, `description`, `createdAt`,
  `updatedAt`. Response: `{ totalCount, items: [{ id, name, namespace,
  description, claims: string[], userCount, createdAt, updatedAt }] }` (open to
  every registered client; other namespaces are invisible).
- `GET /api/svc/me/users/:userId/roles` — a related user's roles in your
  namespace, each `{ id, name, namespace, claims: string[] }` (401 if the
  user is not a member).
- `POST /api/svc/me/roles` — body `{ "name", "claimKeys": [...], "description?" }`.
  Every key must be in your namespace and the approved catalog; a foreign
  key is 400. The stored role name is namespaced as
  `<serviceNamespace>_<name>` (idempotent, e.g. `sales_editor`), so two
  namespaces can never collide. Namespace is derived from the keys, so it is
  always yours. Returns `201` with the role view.
- `PATCH /api/svc/me/roles/:roleId` — replace `claimKeys` / `name` /
  `description`; the edit may not leave your namespace. A renamed role is
  namespaced the same way as creation. Returns the role view.
- `DELETE /api/svc/me/roles/:roleId` — holders lose its keys (cascade). `204`.
- `POST /api/svc/me/roles/:roleId/assign` — body `{ "userIds": [...], "reason?" }`.
  Response `{ assigned: number, assignedIds: string[], skipped: [{ userId,
  reason }] }`. Per-user skips are reported, not thrown. Only related
  (namespace-member) active users are eligible; non-related and unknown ids
  get the same skip reason (`"user is not related to this service"`) — no
  user-existence oracle.
- `DELETE /api/svc/me/roles/:roleId/assign/:userId` — remove one related
  user's assignment (404 for non-related users and non-holders). `204`.

A role id outside your namespace is `404` on every role route (it does not
exist for this client). Authorization failures: `401` missing/wrong Basic
credentials or non-member user read; `403` untrusted write; `404` unknown or
foreign role/user; `400` invalid key or body.

Role writes carry provenance `svc:<clientId>` on the role's claim rows
(`addedBy`) and assignment rows (`assignedBy`). A role id from another
namespace is reported as 404 — it does not exist for this client. Removing
a namespace membership still stops the role's keys from travelling at mint
time; the assignment row is not deleted by the client surface.

Admin-console role management (`/api/roles`, guarded by `idp.admin.claims`)
is unchanged and spans all namespaces.
