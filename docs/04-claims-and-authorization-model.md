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

Matching is **prefix matching on dot boundaries** — the shared SDK is the only place this logic lives, so every service matches identically:

```typescript
// shared SDK (libs/iam-sdk)
export function hasClaim(granted: string[], required: string): boolean {
  const parts = required.split('.');            // ['inventory','products','delete']
  for (let depth = parts.length; depth >= 1; depth--) {
    if (granted.includes(parts.slice(0, depth).join('.'))) return true;
  }
  return false;
}
```

**Never `startsWith()`** — a naive string prefix would let `inventory` match `inventory2`. Segment-based matching is the fix; it ships inside the guard so no service reimplements it.

## What goes in the JWT — raw grants, not expanded actions

The token stores what the admin granted, not the expansion:

```jsonc
{
  "iss": "https://sso.corp.local",
  "aud": "inventory",                          // per-service audience
  "sub": "9f3c2a71-...",                       // canonical user id (AD or local)
  "preferred_username": "jdoe",
  "claims": ["inventory", "billing.invoices", "crm.contacts.read"],
  "sid": "sess_abc123",
  "jti": "at_x7f...",
  "exp": 1735689600
}
```

Why raw: expanding `inventory` into all actions would bloat tokens as catalogs grow and make every deploy invalidate token contents. Raw grants keep tokens tiny (a handful of strings), and the guard's 3-step check resolves coverage in microseconds.

**Audience is per-service** (RFC 8707 resource indicators): the `inventory` token contains only `inventory.*` claims (plus nothing from other services' namespaces) — small *and* private.

## The claims broker

### Event A — catalog sync (service → IdP, at startup)

Each service publishes the claim catalog it exposes. Catalog entries are **auto-derived from code** via the `@RequireClaim()` decorator — a shared `ClaimsModule.register({ service, broker })` scans decorated routes at bootstrap and publishes, so code and catalog can never drift:

```jsonc
{
  "event": "iam.claims.catalog.sync",
  "service": "inventory",
  "emittedAt": "2026-11-28T09:00:00Z",
  "claims": [
    { "key": "inventory.products.list",   "title": "View products" },
    { "key": "inventory.products.create", "title": "Create product" },
    { "key": "inventory.products.delete", "title": "Delete product" }
  ]
}
```

```typescript
// in the client service
@RequireClaim('inventory.products.delete')   // ← this IS the catalog entry
@Delete('products/:id')
productsDelete(@Param('id') id: string) { ... }
```

### Event B — runtime binding (service → IdP, business-driven)

Services know business context ("this user was promoted to warehouse manager") and can push binding changes:

```jsonc
{
  "event": "iam.user.claims.granted",
  "service": "inventory",                  // may only touch "inventory.*"
  "user": { "sub": "9f3c2a71-..." },       // canonical sub from their JWT
  "claims": ["inventory.products.create"],
  "grantedBy": "jdoe",
  "reason": "promoted to warehouse manager"
}
```

### Broker security rules (mandatory)

1. **Namespace ownership** — a service may only register or grant claims inside its own `service.*` namespace. `inventory` can never grant `billing.*`.
2. **Signed events** — per-service HMAC keys (or mTLS) on every broker message; provenance is verified before applying.
3. **Approval workflow** — new claims arriving via catalog sync land as `pending` in the admin UI; an admin approves before any user can be granted them. (Per-service setting may auto-approve trusted services.)
4. **Grants bind to canonical `sub`** — source-agnostic; AD and local users are handled identically.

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
