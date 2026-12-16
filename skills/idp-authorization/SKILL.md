---
name: idp-authorization
description: Authorization via the internal IdP claim system: claim keys <namespace>.<controller>.<action>, the claims[] array in access tokens, the normative dot-boundary hasClaim matching algorithm (never startsWith), route-guard patterns, building local rules on top of the user list, and the sid deny-cache for closing the revocation window. Sub-skill of idp-client; load it when gating routes or actions on claims.
---

# Authorization — the claim system

Authoritative spec: `docs/04-claims-and-authorization-model.md` and
`docs/14-external-client-integration.md` §1.5. Reference implementation:
`hasClaim` in `apps/hr-portal-next/src/session.ts`.

## Model

- Claim key: `<namespace>.<controller>.<action>` — e.g.
  `inventory.products.list`. The namespace comes from the client's verified
  registration; controllers/actions are the client's own vocabulary.
- The access token carries `claims[]` — the user's granted claims, filtered to
  the token's namespaces (the client's own namespace, plus any claim-scopes
  the client requested and is assigned).
- Grants are **admin actions in the IdP console** (or role-sourced
  `role:<name>`, or group-rule-driven from AD groups). A service can publish
  what claims *exist* (the catalog) but never who *holds* them —
  `iam.user.claims.granted` is denied by policy.
- The `claims[]` snapshot is taken at token-issue time. A console grant/revoke
  takes effect on the user's next token (refresh), or immediately via the
  `iam.user.claims.updated` broker event if the client caches.

## Claim matching — dot-boundary prefix (normative)

docs/14 §1.5 gives the normative algorithm: walk the required claim's dot
parts from **full length down to 1**; if any prefix at a dot boundary is
itself granted, the claim matches:

```ts
// normative algorithm from docs/14 §1.5
export function hasClaim(granted: string[], required: string): boolean {
  const parts = required.split('.');
  for (let depth = parts.length; depth >= 1; depth--) {
    if (granted.includes(parts.slice(0, depth).join('.'))) return true;
  }
  return false;
}
```

`inventory` covers every `inventory.*` claim; `inventory.products` covers
`inventory.products.*`. **Never `startsWith`** — `inventory` must not match
`inventory2`; a bare prefix match is a known security bug.

> Implementation note: the demo portals ship a simplified two-level variant
> (`apps/hr-portal-next/src/session.ts` — exact match, or `svc` / `svc.*`
> covering the whole service), which is sufficient for their flat
> `svc.controller.action` catalogs. When generating code for a client with
> deeper claim trees, implement the docs/14 algorithm above — it is the
> authoritative one.

Route guard pattern (`apps/hr-portal-next/src/guard.ts`):
```ts
if (!session) return { error: NextResponse.json({ error: 'unauthenticated' }, { status: 401 }) };
if (!hasClaim(session.claims, 'hr.employees.list'))
  return { error: NextResponse.json({ error: 'insufficient_claims', required: 'hr.employees.list' }, { status: 403 }) };
```

## Local rules on the user list (the client-side authorization pattern)

The IdP only says "user X holds claim `hr.employees.update`". It is
deliberately **not** a policy engine — thresholds, row-level filters,
delegations, business rules are the client's own concern. The standard
pattern for a client that manages its own rules:

1. **Pull the user list** from `GET /svc/me/users` (namespace members with
   status) — the `idp-svc-api` skill.
2. **Pull each user's grants** from `GET /svc/me/users/:id/claims` (the exact
   `claimKey`/`grantedBy`/`reason` provenance, own-namespace only).
3. **Apply local rules in the client's environment** — map claim keys to
   roles/permissions, add local constraints (office hours, data ranges,
   approval chains), store in the client's own database.
4. **Keep the cache fresh** — refresh on a schedule (claim TTL is at most the
   refresh cycle) and react to `iam.user.claims.updated` broker events by
   invalidating that user's cached grants; re-read lazily on next request.

Validation order per request: verify the access token (`idp-auth` skill)
→ reject if `sid` is in the deny-cache → `hasClaim(claims[], requiredClaim)` →
then (optionally) local rules on top.

## Deny-cache (closing the revocation window)

A revoked user's access token stays cryptographically valid until `exp` (10
min). To close that window to seconds:

- Consume `iam.session.revoked` events (`idp-broker` skill), add `sid` to
  a deny-cache with TTL ≥ access-token TTL (15 min safe).
- Reject any request whose token carries a denied `sid`.
- Complement with back-channel logout if registered.
- Idempotency: duplicate deliveries happen; acting twice must be harmless.
