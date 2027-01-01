# 04 — Claims & Authorization Model

Authorization is **central**: the IdP is the single source of truth for what each user may do; services declare their actions and enforce locally against JWT claims.

## Claim format

```
service.controller.action
```

Exactly three dot-separated segments, all `snake_case`/`kebab-case` identifiers, e.g.:

```
inventory.products.list
inventory.products.create
inventory.products.delete
billing.invoices.list
crm.contacts.read
```

## Grant hierarchy (three levels)

An admin can grant a user:

| Grant | Covers |
| --- | --- |
| `service` | **every** controller and action of the service — including actions deployed later |
| `service.controller` | every action of that controller — including actions deployed later |
| `service.controller.action` | exactly that action |

Matching is **prefix matching on dot boundaries**. This exact algorithm is
normative ([docs/14 §1.5](./14-external-client-integration.md#15-claims-in-the-token)):
every service must implement it identically, so it is specified rather than
shipped as code:

```typescript
// the one algorithm — IdP, demos and external services alike
export function hasClaim(granted: string[], required: string): boolean {
  const parts = required.split('.');            // ['inventory','products','delete']
  for (let depth = parts.length; depth >= 1; depth--) {
    if (granted.includes(parts.slice(0, depth).join('.'))) return true;
  }
  return false;
}
```

**Never `startsWith()`** — a naive string prefix would let `inventory` match `inventory2`. Segment-based matching is the fix; it ships inside the guard so no service reimplements it.

## Roles — grant a collection, not a list

A **role** is a named, reusable collection of claim keys the admin defines
once and assigns to many users — instead of granting each claim per user
(roles were previously called "claim bundles"). The same shape as a Scope
(which widens a *client's* namespaces), but on the user side:

| | Scope (client-side) | Role (user-side) |
| --- | --- | --- |
| holds | service namespaces | claim keys (any grant level) |
| assigned to | clients (M:N) | users (M:N) |
| effect | token may carry those namespaces' claims | token carries those claim keys |
| exercised | client requests the scope by name | always on — no request needed |

Rules:

- **Single namespace** — every claim key a role holds must share its stored
  namespace: an `hr-admin` role can only carry `hr.*` claims. The namespace
  stays stored even if the role's claim pattern is cleared, so assignments
  and service ownership remain intact. A user may hold ZERO or many roles,
  from any namespaces they hold.
- **Four independent sources** — a user's direct grants, directly assigned
  roles, active group claim patterns, and active group role assignments stay
  in their own tables. Adding a user to a group never copies group claims or
  roles into `Grant` or `UserRole`.
- **Union at mint time** — `claimsGetForUser` resolves all four sources for
  the user, unions and deduplicates their keys, then applies active namespace
  membership and audience/requested-scope filters. A source change affects
  only that source; removing a direct grant does not remove the same key
  granted by a role or group.
- **Assignment requires the role's namespace** (docs/06) — the per-claim
  membership gate has a role counterpart: a user may only be ASSIGNED a
  role if they hold its namespace. Without it, a sales role could be
  assigned to an hr-only user and would be dead weight (mint drops
  non-member keys anyway) — so `assignRole` skips such users with a
  reported reason instead. Because the single-namespace rule caps every
  edit, a role can never outgrow a holder's memberships after assignment.
- **No per-user rows** — a role assignment is one `UserRole` row.
  Assigning `hr-editor` (2 keys) to 50 users is 50 assignment rows, not 100
  grant rows.
- **Edits re-propagate** — the role is re-read at every mint, so adding a
  key to `hr-editor` changes the NEXT token of all 50 holders; no user row
  is touched. Every role edit publishes `iam.user.claims.updated` per
  holder so services flush cached profiles immediately.
- **Same validation as direct grants** — a full key must be an approved
  catalog leaf at write time; a retired key is refused. A role can never
  smuggle in a key the grant path would reject.
- **Role and group keys in views** — the console's effective-permissions
  view and the svc API's `/svc/me/users/:id/claims` report every contribution
  with a source type and source name. Overlapping sources remain separate
  rows, so administrators can see why access remains after one source is
  edited. Unassigning a role (or removing a group rule) never touches direct
  grants or another role/group source.
- **Namespace-scoped client management** — a **trusted** client may manage
  roles over `/svc/me/roles` for its OWN namespace only: list/create/edit/
  delete and assign/unassign to its related users. The namespace is derived
  from the authenticated client row; foreign claim keys are 400, foreign
  role ids are 404 (no existence oracle), and role writes are gated on
  `OidcClient.trusted` (untrusted → 403). Client-created role names are
  stored namespaced as `<serviceNamespace>_<name>` (idempotent), the same
  rule as client-created users, so two namespaces can never collide on the
  globally unique name. Assignment still requires the
  target user to hold the role's namespace, and non-related/unknown user
  ids share one skip reason. Trusted clients may also create **local** users
  bound to exactly their own namespace and change the password of a local
  user holding their namespace (unknown/non-member → identical 404, AD →
  409); editing any other user field or changing memberships stays
  console-only. Admin console `/api/roles` remains the cross-namespace
  surface.

## Source pattern writes and token reduction

Each source stores its own normalized pattern. Mutations use full `PUT`
replacement semantics; the server validates the submitted keys and removes
descendants covered by an explicit ancestor before saving. For example,
`["service1", "service1.controller", "service1.controller.action"]`
is stored as `["service1"]`. A complete set of leaf keys stays as leaves in
that source, because other sources may contribute to the complete catalog
coverage. The admin direct-grant endpoint is
`PUT /api/users/:userId/claims/direct/:namespace`; trusted clients use
`PUT /api/svc/me/users/:userId/claims`. A role and a group have their own
claim-pattern `PUT` endpoints. Metadata and assignment PATCH endpoints do
not mutate claim patterns. Optional `expectedClaims` makes stale replacement
requests fail with `409`.

At **token mint** (`ClaimsService.claimsGetForUser`), after resolving the
four independent sources and applying namespace/audience gates, the union is
reduced to the **minimal equivalent claim set** by
`reduceClaims(keys, approvedCatalog)` (`src/common/utils/claims.ts`):

| Effective coverage | Token claim emitted |
| --- | --- |
| every **approved** action of a controller | `service.controller` |
| every **approved** controller of a service | `service` |
| partial coverage (e.g. all but one action) | the individual granted keys, untouched |
| raw key with no approved catalog node (legacy/retired) | passed through untouched |

Worked example — `testclient_user1`:

- grant all four actions of `testclient.demo` individually →
  `"claims": ["testclient.demo"]`
- grant every controller of `testclient` → `"claims": ["testclient"]`
- grant all but one action (`create`, `delete`, `read`) →
  `"claims": ["testclient.demo.create", "testclient.demo.delete", "testclient.demo.read"]`
- grant every controller **except one** → the covered controllers collapse to
  their `svc.ctrl` wildcards, the incomplete controller stays as leaves, and
  the service does **not** collapse.

Completeness is judged against the **approved** catalog only; retired entries
do not count. Collapsing is safe because a wildcard claims exactly what the
leaves claimed (dot-boundary `hasClaim`), plus actions deployed later — the
documented "covers future actions too" behaviour. The token therefore carries
what the admin effectively granted, not the expansion, and stays small as
catalogs grow.

```jsonc
{
  "iss": "https://sso.corp.local",
  "aud": "inventory",                          // per-service audience (RFC 8707)
  "sub": "9f3c2a71-...",                       // canonical user id (AD or local)
  "preferred_username": "jdoe",                // human-readable login name — in the AT itself
  "client_id": "inventory-web",                // the client that redeemed the code
  "scope": "openid profile email offline_access",
  "claims": ["inventory", "billing.invoices", "crm.contacts.read"],
  "sid": "sess_abc123",                        // services key their revocation deny-cache on this
  "jti": "at_x7f...",
  "exp": 1735689600
}
```

`preferred_username` is set by `extraTokenClaims` in the provider factory — the same `user.username` value `findAccount` serves for id_token / userinfo — so resource services and portals can read "signed in as jdoe" straight from the access token, no userinfo round-trip needed.

**Visibility of synthesized wildcards.** Because the stored rows stay the raw
leaves while the token carries the collapsed wildcard, the console's
effective-permissions view reports `reducedClaims` (the user-wide canonical
reduced union of all held grants — **not** a next-token preview: minting
further filters by active namespace membership and the token's audience /
requested scopes) and `synthesizedClaims` (reduced claims not stored verbatim
— wildcards born from complete leaf coverage). When `synthesizedClaims` is
non-empty the Effective tab shows a warning chip + banner listing them and
noting they cover actions deployed later, whenever a token carrying that
namespace is minted. An admin who wants leaf-only semantics leaves at least
one approved action of the controller ungranted.

**Audience is per-service** (RFC 8707 resource indicators): the `inventory` token contains only `inventory.*` claims (plus nothing from other services' namespaces) — small *and* private.

## The claims broker

The broker exists for ONE purpose: **syncing the claim catalog**. Clients
declare what they expose; the IdP records it. Grants are never made over the
broker (see "Services never grant" below).

### Catalog sync (client → IdP, at startup + hourly heartbeat)

A client publishes the BARE claims it exposes. It does **not** know or send
its service namespace — the IdP owns that:

```jsonc
{
  "event": "iam.claims.catalog.sync",
  "client": "example-service",       // the registered client_id, NOT a namespace
  "emittedAt": "2026-11-28T09:00:00Z",
  "claims": [
    { "claim": "products/list",   "title": "View products" },
    { "claim": "products/create", "title": "Create product" },
    { "claim": "products/delete", "title": "Delete product" }
  ]
}
```

The IdP looks up the `OidcClient` row for `example-service`, verifies the HMAC
with **that row's** `brokerKey`, reads its `serviceNamespace` (`inventory`),
and composes the qualified key itself:

```
inventory + products/delete  →  inventory.products.delete
```

So a client can misname a controller, but it can never reach another
service's namespace — it never supplies one. A claim containing a dot or a
second slash is rejected outright with an audit row.

```typescript
// in the client service — bare, no service prefix
@RequireClaim('products/delete')   // ← this IS the catalog entry
@Delete('products/:id')
productsDelete(@Param('id') id: string) { ... }
```

The SDK derives the namespace from the client's `resource` indicator
(`<issuer>/rs/<namespace>`) for **enforcement** (tokens carry qualified
claims), and publishes the bare form for the catalog.

### Reconciliation — missing / trailing claims

A catalog sync declares a client's whole catalog, so the IdP can tell what is
missing. On every sync:

| Situation | Result |
| --- | --- |
| Claim not seen before | created, **grantable immediately** |
| Claim already present | title + `syncedAt` refreshed |
| Claim was retired, now declared again | back to grantable |
| Claim this client declared before but no longer does | **retired** |

Retirement is scoped by `source`: only rows the broker itself created
(`source='broker'`) are eligible. Admin- and seed-registered entries in the
same namespace are never touched by a client's sync.

There is **no time-based sweep**: reconciliation happens when a client
actually syncs. A service that is decommissioned and never syncs again keeps
its entries until an admin retires them.

An admin re-registering a key in the console (`POST /claims/catalog`) reopens
it the same way: the row's status goes back to approved. Retirement is
reversible from both sides, so a claim retired by mistake is one click from
grantable again.

### Admin registration — one form for the whole tree

The console's **Add claims** dialog walks service → controller → action and
offers two modes under the same form:

- pick an existing service and an existing controller, then add one or more
  actions (the common case);
- type a service and/or controller that do not exist yet. The catalog has no
  separate "service" or "controller" table — a controller exists exactly
  because at least one of its actions is a catalog leaf, and a service exists
  because at least one of its controllers does. Creating them is therefore
  just registering the first leaf underneath.

Because a leaf carries its full `service.controller.action` key, the dialog
queues several actions before submitting them in one request; each queued row
keeps the key it was added under, so changing the service afterwards does not
silently retarget earlier rows.

### No approval workflow

Being in the catalog only makes a claim **grantable** — it grants nobody
anything. The access decision is the admin granting it to a user (or an AD
group rule matching at login). An approval step on the catalog would be a
second click on a menu, so there isn't one.

### Broker security rules (mandatory)

1. **The IdP owns the namespace** — clients send `controller/action`; the IdP prefixes it from the verified client row. A client cannot name, guess or spoof another service's namespace.
2. **Signed events** — per-service HMAC keys (or mTLS) on every broker message; provenance is verified — and the verified row is what supplies the namespace — before applying.
3. **Grants bind to canonical `sub`** — source-agnostic; AD and local users are handled identically.
4. **Services never grant over the broker** — trusted clients may replace
   direct user patterns and role patterns only in their own namespace. Group
   rules are admin-managed and remain in group source tables.
   `iam.user.claims.granted` is rejected at the broker boundary, not merely
   undocumented.

### Revocation events (IdP → services)

```jsonc
{ "event": "iam.session.revoked",   "sid": "sess_abc123", "sub": "9f3c..." }
{ "event": "iam.user.claims.updated", "sub": "9f3c..." }
```

Services subscribe; the SDK maintains a small in-memory deny-cache for revoked `sid`s and flushes cached profiles on claim updates. Details in [05](./05-sessions-tokens-and-revocation.md).

## Enforcement in services

The IdP only *sets* claims in the JWT; **matching happens in the client services' authorization middleware**:

```typescript
// shared SDK guard
@Injectable()
export class ClaimsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>('required-claims', [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!required?.length) return true;
    const user = ctx.switchToHttp().getRequest().user;
    return required.every((claim) => hasClaim(user.claims, claim));
  }
}
```

## Admin UI requirements

- Grants are edited against the **catalog tree** (service → controller → action) — admins pick nodes, they never free-type claim strings; typos can't become security holes.
- **Effective-permissions view**: resolve catalog × grants so an admin sees exactly what a user can do today (e.g. user has `inventory` → list every covered action).
- **Wildcard hint**: granting `service`/`service.controller` shows "covers future actions too" — auto-coverage of newly deployed actions is the default behavior and must be explicit in the UI.

## Propagation of grant changes

Admin edits grants → the user's **next token refresh** (≤ access-token TTL, 5–10 min) picks up the new claims; the `iam.user.claims.updated` event lets services flush cached profiles within seconds. Revocation semantics (immediate kill) are covered in [05](./05-sessions-tokens-and-revocation.md).


## Scope widening (client token claims)

A client's tokens carry its **own namespace's** grants by default — no admin
action, no scope request needed. Admin-defined **claim scopes** (docs/06
models `Scope` / `ScopeService` / `ClientScope` — assignments are **M:N**)
can only WIDEN that set, and only when the client exercises them
(implemented 2026-12-08):

1. **Default (own namespace)**: a client token for `/rs/hr` carries
   `['hr', …hr.* grants]` — every client gets this for free.
2. **Widening (assigned + requested)**: the admin assigns zero or many
   scopes to the client (e.g. `hr-sales` → services `['hr','sales']` and
   `reports` → services `['reports']`). The client then sends the scopes'
   NAMES in the authorization request's `scope` parameter
   (`scope=openid profile email hr-sales reports`) — any subset of its
   assignments. The token's allowed namespaces become
   `own ∪ ⋃ scope.services` (the namespaces UNION across every requested
   scope), and the token's `scope` claim carries the exercised names so the
   widening survives refresh.
3. **Unassigned scope requested**: rejected at the authorization endpoint
   with `400 invalid_scope` — an unassigned scope is not silently ignored,
   because the issued token's `scope` would omit a name the client asked
   for (a hard error in standards-based libraries).

Worked example — an admin defines scopes `hr-sales` (services `hr`,
`sales`) and `reports` (services `reports`), and assigns BOTH to an HR
client; user `jdoe` holds grants `hr`, `sales`, `reports`:

- HR client, `scope=openid`, resource `/rs/hr` → claims `['hr', …]` (own
  namespace — the default; assignments alone add nothing).
- HR client, `scope=openid hr-sales`, resource `/rs/hr` → claims
  `['hr', 'sales', …]` (widened; the token is still aud-bound to `/rs/hr`).
- HR client, `scope=openid hr-sales reports`, resource `/rs/hr` → claims
  `['hr', 'sales', 'reports', …]` (UNION across both requested scopes).
- HR client, `scope=openid hr-sales sales` (`sales` is not a scope name,
  and `hr-sales` alone does not cover it) → `400 invalid_scope` unless a
  scope with that exact name is assigned.
- A `sales` client, `scope=openid sales` (assigned, own namespace) → claims
  `['sales', …]` — an own-namespace scope is a no-op by construction.

Unassigning a scope (or removing a service from it) applies to the NEXT
token — issued tokens die with their exp/sid as before.

Admin surface: `GET/POST/PATCH/DELETE /api/Scopes` (guarded by
`idp.admin.clients`) + `scopeIds: string[]` on client create/update ([] =
clears all assignments; absent = unchanged); the console has a Scopes page
and a multi-select scope picker on the Clients page. `GET /api/Scopes/namespaces`
returns every known service namespace (clients' serviceNamespace ∪ the claim
catalog's services, tagged with origin) — the Scopes page's multi-select
picks from it, with free-text add for namespaces nothing has registered yet
(an unknown namespace releases no claims — grants must exist to travel).
