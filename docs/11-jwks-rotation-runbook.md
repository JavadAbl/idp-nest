# 11 — JWKS rotation runbook

The IdP signs access tokens and `logout_token`s with the ES256 key in the
`OIDC_JWKS` environment variable (single-line JWKS JSON containing the private
`d`). Services verify against the public half via `GET /oidc/jwks` — **the
trust root is the JWKS endpoint, so rotation never touches service
configuration.** Rotation is zero-downtime by overlap, driven by the
environment-based tooling in `apps/idp-api/scripts/`:

```bash
cd apps/idp-api
node --env-file=.env scripts/rotate-jwks.mjs verify   # inspect the current set
node --env-file=.env scripts/rotate-jwks.mjs add      # step 1 — print the new OIDC_JWKS
node --env-file=.env scripts/rotate-jwks.mjs prune    # step 3 — print the new OIDC_JWKS
```

The rotation commands print the **updated** `OIDC_JWKS` value to stdout and
status messages to stderr. Put the new value into your secret manager (or
`.env`), then restart every IdP replica so the process loads it; `--env` wraps
the updated JSON as a ready-to-paste `OIDC_JWKS='...'` line. The app validates
the keyset at boot and fails fast on malformed or empty JSON.

## When to rotate

- Scheduled: quarterly is plenty for an internal IdP.
- Immediate: suspicion the private key leaked (it lives only in the deployment
  environment / secret store; it must never be in a repo, image layer or backup
  that leaves the host).

## Procedure (no downtime)

1. **Precheck** — `verify`: exactly one signing key, holding private
   material. Note the current token TTLs (`OIDC_TTL_ACCESS`, seconds).
2. **Add** — `add` generates a new ES256 key, prepends it (oidc-provider
   signs with the first key) and keeps the old one in the set. Put the printed
   `OIDC_JWKS` into the environment (secret store / `.env`) and restart all
   replicas. Both keys are now served by `/oidc/jwks`; new tokens carry the new
   `kid`.
3. **Overlap window** — wait at least the ACCESS token TTL (+ 2 min skew).
   Old-key access tokens still verify against the still-published old key.
   Refresh tokens need no extra window: they are rotated on every use, so
   the next refresh mints with the new key. `logout_token`s live 2 minutes.
4. **Prune** — `prune` drops every signing key except the newest. Put the
   printed `OIDC_JWKS` into the environment and restart all replicas.
   `/oidc/jwks` stops serving the old key; any old-key token still in flight
   fails verification (the deny-cache treats it as unauthenticated — 401, the
   client refreshes).
5. **Verify** — one login round-trip against a service (or the demo suite),
   plus `verify` showing a single signing key.

## Rollback

Before prune: restore the previous `OIDC_JWKS` value in the environment and
restart — nothing else changed. After prune: only if old-key tokens must keep
verifying (they mostly shouldn't — they expire within the TTL you already
waited).

## Operational rules

- Prune is refused while >2 signing keys exist (`add` twice without `prune`)
  and prune refuses to leave zero keys — the script fails loudly instead of
  bricking the IdP.
- Every replica must receive the SAME `OIDC_JWKS` value; changing the value
  requires a rolling restart because the keystore is read once at boot.
- Services need NOTHING: no config change, no redeploy, no cache flush
  (JWKS responses are fetched with a short cache and re-fetched on unknown
  `kid` by jose's `createRemoteJWKSet`).
