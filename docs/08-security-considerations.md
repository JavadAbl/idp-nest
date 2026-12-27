# 08 — Security Considerations

Mandatory mitigations, not nice-to-haves. Each maps to a threat we accept exists because we run an IdP — the single most valuable target in the network.

## Credentials & AD

| Threat | Mitigation |
| --- | --- |
| Password sniffing on the AD path | **LDAPS (636) only**, TLS certificate validation against the corporate CA; refuse to start on cert failure |
| IdP becoming a password store | AD passwords exist only transiently in memory for the bind call; never logged, never persisted |
| Brute force via the login page | Rate limiting + exponential backoff per username and per source IP; AD accounts additionally inherit **AD lockout policy** |
| Local-user password theft | **argon2id** hashes; no plaintext, no admin "view password"; minimum-length policy; passwords are permanent until an admin or a namespace-trusted client changes them (no forced first-login change) |
| Local users never locking out | `failed_attempts` + `locked_until` mirroring the AD policy — both account types must look identical to an attacker |
| Typos causing AD lockouts | AD fallback **only when the username is not a known local user** — no accidental failed binds against AD |

## Tokens & sessions

| Threat | Mitigation |
| --- | --- |
| Leaked refresh token | **Rotation with reuse detection**: every use consumes the token and issues a replacement; replaying a consumed token revokes the whole token family and raises a security audit event. Strict — no server grace window. The retry race is the client's to absorb: serialize refresh per token (docs/14 §1.6) |
| Long-lived stolen access token | **Short TTL (5–10 min)**; tokens carry `sid` + `jti` for deny-list checks |
| Privilege persistence after "logout" | Revocation kills the refresh family, publishes `iam.session.revoked`, services deny-cache the `sid` in seconds; high-security services opt into the Redis deny-list check for a hard guarantee |
| Session hijacking | Secure/HttpOnly/SameSite cookies; `sid` bound to session record (IP/UA recorded, reviewed in the admin UI); idle + absolute session timeouts |
| Key compromise | JWKS with `kid` rotation; private keys never leave the IdP (file/KMS-backed); rotation is a documented, rehearsed runbook |

## Claims broker

| Threat | Mitigation |
| --- | --- |
| Rogue client claiming another service's namespace | **The IdP owns the prefix**: clients publish bare `controller/action` and the IdP composes the key from the *verified* `OidcClient` row. A client never supplies a namespace, so it cannot reach another one |
| Forged events | **Per-service HMAC keys** (or mTLS) on every broker message; provenance verified before applying anything — the verified row is also what supplies the namespace |
| A compromised client adding claims to make them grantable | Claims it adds land in its OWN namespace and grant nobody anything until an admin grants them. No approval step guards the catalog because the catalog is only a menu; the grant click is the gate |
| Stale catalog confusing admins | Reconciliation retires entries a client stops declaring (scoped to `source='broker'`, so admin/seed entries survive). Note: this is **sync-time**, not a timer — a service that never syncs again keeps its entries until an admin retires them |

## Authorization semantics

| Threat | Mitigation |
| --- | --- |
| Prefix-matching bugs (`inventory` matching `inventory2`) | `hasClaim()` matches on **dot boundaries** only. The algorithm is normative in docs/14 §1.5, and the IdP's implementation is the reference the demos copy |
| Wildcard grants silently covering new risky actions | The admin UI shows "covers future actions" on service/controller-level grants; effective-permissions view resolves catalog × grants; auto-coverage default is a conscious, documented decision |
| `auth_source` used for authorization | `auth_source` (if present) is **audit-only**; authorization decisions derive solely from `claims` |
| Confused deputy between services | Per-service audience on access tokens (`aud` + resource indicators); the `inventory` token never contains `billing.*` claims |

## Admin surface

| Threat | Mitigation |
| --- | --- |
| Admin takeover | Admin accounts are IdP users with a dedicated claim (`idp.admin.*`); profile/password ops only for `source='local'`, AD accounts read-only for those fields (status remains controllable); every admin action writes an append-only **audit event** |
| Trusted client abusing user management | Trusted clients can create local users only in their own namespace and change passwords only for local users holding their namespace; namespace comes from the authenticated client row, never the request body; non-member/unknown ids get identical 404 responses |
| No traceability | Audit log records logins, failed logins, grant changes, revocations, broker-applied changes (actor, target, detail, IP, timestamp) |
| Swagger leaking in prod | The complete `/admin/docs` surface (console + svc) is disabled when `NODE_ENV` starts with `prod`. The public `/docs` variant stays mounted but contains only the client-facing `/svc` API (already documented in docs/14) |

## Operational

- **Samba AD DC container** for dev/test — no development credentials ever touch production AD.
- Secrets via environment + the template's Joi-validated config; broker keys and cookie keys rotated on a schedule; no secrets in the repo (`.env.example` documents keys only).
- Security-relevant events (reuse detection, lockouts, namespace violations on the broker) raise alerts, not just log lines.
