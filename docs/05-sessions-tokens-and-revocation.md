# 05 — Sessions, Tokens & Revocation

Requirements: refresh tokens, **refresh token revocation** for manually logging users out, and **tracking of logged-in users**.

## Token & session inventory

| Artifact | Lifetime | Stored where | Purpose |
| --- | --- | --- | --- |
| IdP session cookie | days (idle timeout + absolute cap) | cookie + Redis (`sid`) | SSO across services — "logged in at the IdP" |
| Authorization code | 60 s, single-use | Redis (`oidc-provider`) | code exchange step |
| Access token (JWT) | **5–10 min** | nowhere (self-contained) | API authz; carries `claims`, `sid`, `jti` |
| Refresh token | days–weeks, **rotating** | Redis + Postgres reference | silent renewal of access tokens |
| IdP login session record | life of session | Postgres `sessions` | the "who's logged in" registry |

`oidc-provider` gives us the protocol machinery (rotation, single-use codes, JWKS); we add the session registry, the revocation flows and the Redis deny-list.

## Session registry (tracking logged-in users)

```prisma
model Session {
  id            String   @id                    // "sid" inside JWTs
  userId        String
  clientIds     String[]                        // services with active grants
  ip            String?
  userAgent     String?
  createdAt     DateTime @default(now())
  lastRefreshAt DateTime @default(now())
  status        String   @default("active")     // active | revoked | expired
  revokedBy     String?                         // admin user id
  revokedAt     DateTime?
}
```

Admin UI "Sessions" view: active sessions per user (IP, device, services, last activity) with a **Logout** button — per session or "logout everywhere". This is the manual-revoke control the requirements demand.

**Expiry reconciliation.** The protocol session lives in Redis and lapses on its own TTL, which writes nothing back to Postgres. Two things keep the registry honest:

- `sessionGetActive()` filters `expiresAt > now()`, so a lapsed row is never listed as online — even between sweeps.
- `sessionSweepExpired()` runs every 5 min per replica and flips lapsed `active` rows to `expired` (an idempotent `UPDATE`, so overlapping replicas are harmless — no distributed lock needed, unlike the directory sync).

Only `active` rows are revocable; `revoked` and `expired` are terminal.

## Refresh rotation & reuse detection

- Every refresh-token use issues a **new** refresh token and invalidates the old one; tokens carry a **family id** shared by the whole chain.
- If an already-rotated token is replayed (classic stolen-token signature) → **the entire family is revoked**, the session is killed, and a security audit event is raised. This is the main defense against leaked refresh tokens; it is enabled by default and never turned off.
- Rotation is **strict and unconditional** (`rotateRefreshToken: () => true`): the old token is consumed on every use and is dead on every replica immediately. There is **no server-side grace window** — `oidc-provider` has none, and masking the consumed flag would let a replayed stolen token work for the length of the window.
- The network-retry race is therefore the **client's problem**: rotate once per refresh token and serialize the attempt across replicas (a lock in the session store, or pin the user to one replica). docs/14 §1.6 spells out the failure mode. The IdP still sees a reused token as theft, always.

## Revocation flow (admin forces logout)

```
Admin clicks "Logout" on a session (or "Logout everywhere" on a user)
  1. IdP: session.status = revoked; delete refresh token family + grants
     from Redis and Postgres; write audit log entry.
  2. IdP publishes  iam.session.revoked { sid, sub }  on the broker.
  3. Each service's SDK adds sid to an in-memory deny-cache →
     the guard rejects requests carrying that sid within seconds.
  4. The user's browser: next access-token refresh fails →
     redirected to the login page. IdP session is gone, so no silent SSO.
```

**The honest caveat — the expiry window.** A revoked user's current access token remains mathematically valid until its `exp`. Handling:

- Default posture: short access-token TTL (5–10 min) + the `iam.session.revoked` event (propagates in seconds) → practical exposure is the event-propagation delay, not the TTL.
- Opt-in hard guarantee (per service, for high-security APIs): the guard also checks `sid` (or `jti`) against a shared **Redis deny-list** — one extra ~1 ms lookup. Most services won't need it.

## SSO logout across services

- **Back-channel logout** (`oidc-provider` `backchannelLogout`): the IdP POSTs a logout token to each client's registered logout URI; services kill their local session cookie and clear caches.
- Front-channel / redirect-based logout as fallback for browser UX ("you have been signed out").
- Logout means: IdP session revoked → all refresh families dead → every service's back-channel notified → deny-cache primed via broker event.

## Grant changes vs. revocation

| Change | Effect | Latency |
| --- | --- | --- |
| Claims granted/removed | next refresh embeds new claims; `iam.user.claims.updated` flushes service caches | ≤ TTL (or seconds with event) |
| Session revoked | refresh fails; deny-cache blocks active tokens | seconds |
| User disabled | all sessions revoked (bulk of the flow above) | seconds |

## What services must implement

Documented end-to-end in [docs/14](./14-external-client-integration.md) —
there is no shared client library, so each service builds these to the spec:

1. Validate JWT locally against JWKS (cached with `kid` refresh).
2. Dot-boundary claim matching (§1.5 — the algorithm is normative, not
   reference code).
3. Subscribe to `iam.session.revoked` / `iam.user.claims.updated`; maintain a
   `sid` deny-cache; flush profile caches.
4. A back-channel logout endpoint if a URI is registered.
5. Serialize refresh per token across every replica (§1.6) — rotation is
   strict, and a replayed token is indistinguishable from theft.

Everything else — issuing, rotating, revoking, tracking — is the IdP's job.
