# 11 — JWKS rotation runbook

The IdP signs access tokens and `logout_token`s with the ES256 key in
`OIDC_JWKS_PATH` (default `jwks.json`). Services verify against the public
half via `GET /oidc/jwks` — **the trust root is the JWKS endpoint, so
rotation never touches service configuration.** Rotation is zero-downtime
by overlap, driven by `apps/idp-api/scripts/rotate-jwks.mjs`. Run it from
`apps/idp-api` (the script resolves `OIDC_JWKS_PATH` against the cwd, and the
keyset lives in that package):

```bash
cd apps/idp-api
node scripts/rotate-jwks.mjs verify   # inspect the current set
node scripts/rotate-jwks.mjs add      # step 1 — new key starts signing
node scripts/rotate-jwks.mjs prune    # step 3 — old key leaves the set
```

In a container, the same paths apply relative to the image's workdir
(`/app/apps/idp-api`), and `docker compose exec idp …` runs there.

## When to rotate

- Scheduled: quarterly is plenty for an internal IdP.
- Immediate: suspicion the private key leaked (it lives only on IdP hosts;
  `jwks.json` must never be in a repo, image layer or backup that leaves the
  host — the runbook assumes the ops secret channel distributes it).

## Procedure (no downtime)

1. **Precheck** — `verify`: exactly one signing key, holding private
   material. Note the current token TTLs (`OIDC_TTL_ACCESS`, seconds).
2. **Add** — `add` generates a new ES256 key, prepends it (oidc-provider
   signs with the first key) and keeps the old one in the set. Both keys are
   now served by `/oidc/jwks`; a `.bak` copy of the previous file is written
   next to it. From this moment new tokens carry the new `kid`.
3. **Overlap window** — wait at least the ACCESS token TTL (+ 2 min skew).
   Old-key access tokens still verify against the still-published old key.
   Refresh tokens need no extra window: they are rotated on every use, so
   the next refresh mints with the new key. `logout_token`s live 2 minutes.
4. **Prune** — `prune` drops every signing key except the newest. `/oidc/jwks`
   stops serving the old key; any old-key token still in flight fails
   verification (the deny-cache treats it as unauthenticated — 401, the
   client refreshes).
5. **Verify** — one login round-trip against a service (or the demo suite),
   plus `verify` showing a single signing key. Keep the `.bak` until then.

## Rollback

Before prune: restore `jwks.json.bak` and restart — nothing else changed.
After prune: only if old-key tokens must keep verifying (they mostly
shouldn't — they expire within the TTL you already waited).

## Operational rules

- Prune is refused while >2 signing keys exist (`add` twice without `prune`)
  and prune refuses to leave zero keys — the script fails loudly instead of
  bricking the IdP.
- Restarting the IdP after `add`/`prune` is not required — the keystore is
  read at boot; schedule the restart in the same change window anyway so
  the file on disk and the running process can't drift.
- Services need NOTHING: no config change, no redeploy, no cache flush
  (JWKS responses are fetched with a short cache and re-fetched on unknown
  `kid` by jose's `createRemoteJWKSet`).
