# 08 — Security Considerations

Mandatory mitigations, not nice-to-haves. Each maps to a threat we accept exists because we run an IdP — the single most valuable target in the network.

## Credentials & AD

| Threat | Mitigation |
| --- | --- |
| Password sniffing on the AD path | **LDAPS (636) only**, TLS certificate validation against the corporate CA; refuse to start on cert failure |
| IdP becoming a password store | AD passwords exist only transiently in memory for the bind call; never logged, never persisted |
| Brute force via the login page | Rate limiting + exponential backoff per username and per source IP; AD accounts additionally inherit **AD lockout policy** |
| Local-user password theft | **argon2id** hashes; no plaintext, no admin "view password"; minimum-length policy; forced change on first login for admin-created accounts |
| Local users never locking out | `failed_attempts` + `locked_until` mirroring the AD policy — both account types must look identical to an attacker |
| Typos causing AD lockouts | AD fallback **only when the username is not a known local user** — no accidental failed binds against AD |

## Tokens & sessions

| Threat | Mitigation |
| --- | --- |
| Leaked refresh token | **Rotation with reuse detection**: replaying a rotated token revokes the whole token family and raises a security audit event. Grace window ≤ 30 s for network races |
| Long-lived stolen access token | **Short TTL (5–10 min)**; tokens carry `sid` + `jti` for deny-list checks |
| Privilege persistence after "logout" | Revocation kills the refresh family, publishes `iam.session.revoked`, services deny-cache the `sid` in seconds; high-security services opt into the Redis deny-list check for a hard guarantee |
| Session hijacking | Secure/HttpOnly/SameSite cookies; `sid` bound to session record (IP/UA recorded, reviewed in the admin UI); idle + absolute session timeouts |
| Key compromise | JWKS with `kid` rotation; private keys never leave the IdP (file/KMS-backed); rotation is a documented, rehearsed runbook |

## Claims broker

| Threat | Mitigation |
| --- | --- |
| Rogue service granting itself privileges | **Namespace ownership**: a service can only register/grant claims inside its own `service.*` namespace — enforced server-side on every event |
| Forged events | **Per-service HMAC keys** (or mTLS) on every broker message; provenance verified before applying anything |
| Typos/new claims becoming instant grants | Catalog sync lands as `pending`; an **admin approves** before grants are possible (auto-approve is a per-service opt-in for trusted services only) |
| Stale catalog confusing admins | Retired services' catalog entries flip to `retired` after a missed-heartbeat window; grants on retired claims surface in the admin UI for cleanup |

## Authorization semantics

| Threat | Mitigation |
| --- | --- |
| Prefix-matching bugs (`inventory` matching `inventory2`) | `hasClaim()` matches on **dot boundaries** only; the matcher ships in exactly one place (shared SDK) so no service reimplements it wrong |
| Wildcard grants silently covering new risky actions | The admin UI shows "covers future actions" on service/controller-level grants; effective-permissions view resolves catalog × grants; auto-coverage default is a conscious, documented decision |
| `auth_source` used for authorization | `auth_source` (if present) is **audit-only**; authorization decisions derive solely from `claims` |
| Confused deputy between services | Per-service audience on access tokens (`aud` + resource indicators); the `inventory` token never contains `billing.*` claims |

## Admin surface

| Threat | Mitigation |
| --- | --- |
| Admin takeover | Admin accounts are IdP users with a dedicated claim (`idp.admin.*`); password ops only for `source='local'`; every admin action writes an append-only **audit event** |
| No traceability | Audit log records logins, failed logins, grant changes, revocations, broker-applied changes (actor, target, detail, IP, timestamp) |
| Swagger leaking in prod | Already handled by the template: docs disabled when `NODE_ENV` starts with `prod` |

## Operational

- **Samba AD DC container** for dev/test — no development credentials ever touch production AD.
- Secrets via environment + the template's Joi-validated config; broker keys and cookie keys rotated on a schedule; no secrets in the repo (`.env.example` documents keys only).
- Security-relevant events (reuse detection, lockouts, namespace violations on the broker) raise alerts, not just log lines.
