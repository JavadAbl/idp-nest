---
name: idp-auth
description: Authentication via the internal IdP (sso.corp.local): the full OIDC authorization-code flow with PKCE S256, the resource parameter, id_token/nonce validation, the access-token validation checklist (typ at+jwt, iss, aud, ES256 via discovery JWKS), userinfo GET /oidc/me, strict refresh rotation and its serialization rules, RP-initiated logout and back-channel logout, plus an error-triage table. Sub-skill of idp-client; load it when wiring login, callbacks, token verification, or logout.
---

# Authentication — OIDC integration

This skill is self-contained and normative for the OIDC integration. The
snippets below are plain TypeScript + `jose` + `fetch` — copy the patterns,
not a library.

## Registration (prerequisite)

An IdP admin registers the client first. The client supplies: `clientId`,
`clientName`, `redirectUris` (exact match, no wildcards), optional
`postLogoutRedirectUris`, `serviceNamespace` (fixed forever, one per client),
optional `backchannelLogoutUris`. Issued in return: `clientSecret` (token
endpoint auth), `brokerKey` (HMAC for broker events, only if broker is used;
generated at registration and returned once, rotatable via the admin console
or `POST /api/Clients/:id/rotate-broker-key`), and the JWKS URL.

`serviceNamespace` is fixed at registration and claims are always qualified
with it server-side — the client never sends it.

## Login prerequisites (what can reject a valid user)

- **Namespace membership** — a user must hold your `serviceNamespace` to
  complete a login for your client. The IdP login page refuses a user who
  lacks it (credentials valid, still no session); the check runs on both
  the password submit and the silent-SSO path. Removing the membership
  therefore locks out future logins immediately. Membership is assigned by
  an admin in the console (or an AD group-rule sync) — the client cannot
  set it via `/svc/me`. For a returning user, a membership removed between
  interactions also blocks the silent SSO path.
- **Account status** — login requires `status === 'active'` **and**, for AD
  accounts, `adEnabled !== false` (directory state). Either being disabled
  refuses the login; there is no forced password-change step on first login.
  Passwords are permanent until an admin or a namespace-trusted client
  changes them.
- **Throttling/lockout** — repeated failed passwords lock the
  username@IP combination for a while; the login page shows a countdown
  message. Do not implement blind login retries in a redirect loop.

## Discovery

Configure by **issuer only** — `https://sso.corp.local`. The document is at
`{issuer}/.well-known/openid-configuration` (also served at
`/oidc/.well-known/openid-configuration`). Do NOT hardcode endpoint paths;
resolve `jwks_uri` from discovery and cache the keyset, refreshing by `kid`
(the IdP rotates its signing keys).

> If discovery returns 404/HTML, the TLS proxy in front of the IdP is
> missing the issuer-root `/.well-known/` route — contact the IdP operator.

Endpoints: `/oidc/auth`, `/oidc/token`, `/oidc/jwks`, `/oidc/me` (userinfo),
`/oidc/session/end` (logout). There is NO revocation endpoint.

## Login flow (authorization code + PKCE S256)

```
GET /oidc/auth?
  response_type=code
  client_id=<clientId>
  redirect_uri=<registered, exact match>
  scope=openid profile email offline_access
  state=<random>            # CSRF — verify on callback
  nonce=<random>            # verify inside id_token
  code_challenge=BASE64URL(SHA256(verifier))
  code_challenge_method=S256
  resource=https://sso.corp.local/rs/<namespace>   # REQUIRED
  prompt=consent             # REQUIRED whenever offline_access is scoped
```

Building the authorization URL (plain TypeScript + `fetch`):
```ts
const url = new URL('/oidc/auth', cfg.issuer);
url.searchParams.set('scope', 'openid profile email offline_access');
url.searchParams.set('code_challenge', pkce.challenge);
url.searchParams.set('code_challenge_method', 'S256');
url.searchParams.set('resource', cfg.resource);
url.searchParams.set('prompt', 'consent');
```

Scopes: `openid` (required) / `profile` (preferred_username, name,
auth_source) / `email` / `offline_access` (refresh token). Claim-scope
widening: if the admin assigned named claim-scopes to the client, requesting
any subset by name widens the token's `claims[]` beyond the client's own
namespace (union). Requesting an unassigned scope name → `400 invalid_scope`.

### Code exchange

`POST /oidc/token` (form-urlencoded), auth **`client_secret_basic`** (the only
enabled method):

```
grant_type=authorization_code
code=<code>
redirect_uri=<same as auth request>
code_verifier=<PKCE verifier>
resource=https://sso.corp.local/rs/<namespace>   # again — required
```

Response: `access_token`, `id_token`, `refresh_token` (only when
`offline_access` granted — check the response `scope` rather than assuming),
`expires_in`, `token_type`.

**Validate the id_token before trusting it**: signature via JWKS, `iss` =
issuer, `aud` = **your client_id** (NOT the resource — that's the access
token's audience), `exp`/`iat` with skew allowance, and `nonce` equals the
value sent in the authorization request (this is what proves the token was
minted for THIS login — reject on mismatch, keep no session).

Codes are single-use, 60 s lifetime.

## Access token — validation checklist

| Check | Rule |
| --- | --- |
| header `typ` | `at+jwt` (RFC 9068) |
| `iss` | `https://sso.corp.local` (exact, no trailing slash) |
| `aud` | `https://sso.corp.local/rs/<your-namespace>` |
| `exp`/`nbf` | standard, 5 s skew |
| alg | ES256, key resolved from discovery `jwks_uri` |
| `sub` | stable user id — key local records on this |
| `sid` | IdP session id — needed for the deny-cache |
| `claims` | array of granted claims (already filtered to your namespace, + any widened scope namespaces) |

Access-token verification with `jose`:
```ts
const { payload } = await jwtVerify(token, await jwksFor(cfg), {
  issuer: cfg.issuer,      // the PUBLIC issuer, never an internal host
  audience: cfg.resource,  // <issuer>/rs/<ns>
  typ: 'at+jwt',
  clockTolerance: 5,
});
```

Access token TTL: 10 minutes (admin-editable). Treat it as short-lived
authorization state, not identity storage. Use the id_token for display
identity at login; read `claims[]` from the access token on every request.

## UserInfo

`GET /oidc/me` with `Authorization: Bearer <access_token>`. Claims by scope:
openid → `sub`; +profile → `preferred_username`, `name`, `auth_source`;
+email → `email` (omitted when user has none).

Works with normal resource-indicator tokens (the IdP serves this endpoint
itself; the oidc-provider built-in would reject `aud`-bearing tokens).
Errors are RFC 6750: `401 + WWW-Authenticate` for
missing/invalid/expired/revoked token (a revoked session invalidates its
tokens immediately — the endpoint checks `sid` liveness, user `status`, and
`adEnabled`); `403 insufficient_scope` when the token lacks `openid`.

Do not poll per request — use it for a server-side profile refresh; the
authorization source of truth is `claims[]` in the access token.

## Refresh

`POST /oidc/token` with `grant_type=refresh_token`, `refresh_token`,
`resource` (**same value — omitting it can drop the audience**), Basic auth.

**Rotation is strict and unconditional.** Every refresh consumes the token and
returns a replacement; the old one is dead immediately. Rules:

- Persist the replacement atomically before using the new access token.
- A replayed refresh token revokes the entire token family, kills the
  session, and raises a security event. The IdP cannot distinguish retry
  from theft.
- Serialize refresh per token across all replicas (shared lock in the
  session store, or pin the user to one replica).
- Retry after a network error is dangerous: if the response was lost in
  transit the token was already consumed. Fail the request and redirect to
  login rather than retrying blindly.

TTLs: refresh token 14 days, IdP session 7 days (a refresh after the session
is gone fails regardless of the token's own expiry).

## Logout

**RP-initiated**: redirect the BROWSER (full navigation, not `fetch`) to
`/oidc/session/end` with `client_id` and `post_logout_redirect_uri`
(registered). The confirmation page then does `POST /oidc/session/end/confirm`
with an `xsrf` token — that is why it must be a browser, not an API client.
Ending the session kills every refresh family and triggers back-channel
logout. `id_token_hint` is accepted instead of `client_id`, but must be a
valid (unexpired) id_token.

The IdP admin console's **Logout** section selects how the confirmation page
behaves for every client (takes effect on the next render, no restart):

- **`all-apps`** (default) — sign-out is unconditional: one action, and when
  the request carries a valid `id_token_hint` the page auto-submits so the
  user only sees a brief "please wait" hop. A request with only `client_id`
  shows a single sign-out button (never auto-submits — that would be logout
  CSRF).
- **`choice`** — standard confirmation with "sign out of everything" and
  "stay signed in". The stay branch drops only the requesting client's grant
  (its refresh family); the IdP session and other clients stay signed in.

Sending `id_token_hint` on logout is therefore recommended: it lets the IdP
verify the requester and skip the interstitial in `all-apps` mode.

Logout route handler (Next.js route handler shown; the redirect is the important part):
```ts
const res = NextResponse.redirect(endSessionUrl(cfg), 303);  // 303, not 307
res.cookies.delete(SESSION_COOKIE);
```

**Deleting only your own cookie is not a logout** — the IdP session survives
and the next "Sign in with SSO" silently re-authenticates the same user.
Account switching: sign out at the IdP, then start a new authorization;
`prompt=login` forces re-authentication without ending the session.

**Back-channel logout** (optional, recommended): register a
`backchannelLogoutUri` (admin console → Clients → Edit → Backchannel logout
URIs). At session death (RP-initiated logout, admin revoke, user disable, or
refresh-token replay) the IdP **POSTs** `application/x-www-form-urlencoded`
`logout_token=<JWT>` to every registered URI. The `logout_token` is an ES256
JWT signed with the same keyset as access tokens; verify against `/oidc/jwks`.

| Claim | Value |
| --- | --- |
| `iss` | `https://sso.corp.local` (exact) |
| `aud` | **your client_id** |
| `sub` | the user's stable IdP id |
| `sid` | the IdP session id that died — matches `sid` in the user's access tokens |
| `iat` / `jti` / `exp` | issuance time, unique id, 2-minute expiry |
| `events` | `{ "http://schemas.openid.net/event/backchannel-logout": {} }` |

Verify in this order: (1) signature + `iss` + `aud`; (2) `events` contains the
backchannel-logout event URI; (3) `iat` is recent and `jti` was not seen before
(replay guard); (4) `sid` — kill that session's local state (cookies / session
store) and add `sid` to your deny-cache; (5) respond `200` (any `2xx`). The IdP
treats delivery as best-effort and audits failures, never retries or blocks the
revoke; a missed push is covered by `iam.session.revoked` and access-token
expiry. Treat the `logout_token` as untrusted until every check passes; an
invalid token should get `400` and no state change.

**Back-channel logout is optional.** A client may not register a URI at all,
and may ignore these notifications (and the broker's `iam.session.revoked`)
without losing correctness: the revoked session's access token simply remains
valid until its own `exp` (10 min by default), and the next refresh fails with
`invalid_grant`. Relying on the access-token TTL alone — do nothing on
revocation, and let the token die by expiry (or refresh, if it comes first) —
is a valid integration choice.

**No single-token revocation exists** (RFC 7009 disabled). "This user is
signed out" = end-session or admin console action; sub-second revocation of
live access tokens is the broker's `iam.session.revoked` event
(the `idp-broker` skill).

## Error triage

| Symptom | Cause |
| --- | --- |
| Login page says the account has no access to this system | user does not hold the client's `serviceNamespace` (admin console → Users → namespaces) |
| Login interrupted by a password-change form | local user with forced first-login password change — let the browser complete the interaction |
| Token has no `claims[]` / guard authorizes nothing | `resource` missing on auth or token request |
| No refresh token despite `offline_access` | `prompt=consent` missing |
| `400 invalid_scope` on auth | claim-scope requested but not assigned to client |
| `400 invalid_target` | `resource` path not `/rs/<namespace>` |
| userinfo `401` | token expired, session revoked (sid), user disabled (status/adEnabled) |
| userinfo `403 insufficient_scope` | token lacks `openid` |
| Next login is same user after "logout" | app deleted its cookie, skipped `/oidc/session/end` |
| id_token rejected | `nonce` mismatch (replay) or `aud` compared against resource instead of client_id |
