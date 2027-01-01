# 14 — External Client Integration Spec

For teams building services **outside this repository** against the IdP.
Language-agnostic: everything here is implementable with a standard OIDC
library plus an AMQP client. Where this document and the in-repo SDK disagree,
**this document wins** — the SDK is one implementation of it, not the spec.

Two independent integrations. Do them in this order:

| # | Integration | Needed for | Section |
| --- | --- | --- | --- |
| 1 | **OIDC login + token validation** | Authenticating users | [§1](#1-oidc-integration) |
| 2 | **Claims broker (RabbitMQ)** | Publishing your claim catalog, receiving revocations | [§2](#2-claims-broker) |
| 3 | **Service API (`/svc/me`)** | Listing users, reading/editing claims, managing roles | [§3](#3-service-api-svcme) |

A service with only #1 works. It just won't appear in the admin console's
catalog, and it won't learn about revocations until access tokens expire.
The Service API is optional; a trusted client uses it to automate grants and
roles without console clicks.

---

## 0. Registration

An IdP admin must register your service before anything works. You need to
supply, and will be issued:

| You supply | Example | Notes |
| --- | --- | --- |
| `clientId` | `inventory` | Unique. Also your broker publisher identity. |
| `clientName` | `Inventory Service` | Display only. |
| `redirectUris` | `https://inventory.corp.local/oidc/callback` | **Exact match** — no wildcards, no prefix matching. |
| `postLogoutRedirectUris` | `https://inventory.corp.local/` | Optional. |
| `serviceNamespace` | `inventory` | Your claims namespace. One per client, unique. |
| `backchannelLogoutUris` | `https://inventory.corp.local/oidc/backchannel-logout` | Optional but recommended ([§1.8](#18-back-channel-logout)). |

| You are issued | Use |
| --- | --- |
| `clientSecret` | Token endpoint auth. Treat as a secret. Returned once on registration; rotate via the admin console or `POST /api/Clients/:id/rotate-secret`. |
| `brokerKey` | HMAC key for signing broker events ([§2.2](#22-signing)). Only if you use the broker. Generated at registration and returned once with the create response; rotate via the admin console or `POST /api/Clients/:id/rotate-broker-key`. |
| IdP public JWKS | `https://sso.corp.local/oidc/jwks` |

> `serviceNamespace` is fixed at registration. Claims are always qualified
> with it server-side — **you never send it**. See [§2.4](#24-claim-namespaces).
> An IdP admin also assigns **namespace memberships** to users; a user who
> does not hold your `serviceNamespace` cannot complete a login for your
> client (the IdP login page refuses them).

> **Login prerequisites.** Besides credentials and namespace membership,
> the account must be `active` in the IdP **and** not disabled in AD (for AD
> accounts). Passwords are permanent until an admin or a namespace-trusted
> client changes them — there is no forced first-login password-change step.
> A trusted client may create local users bound to its namespace and change
> the password of local users holding its namespace — see
> [§3.4](#34-trusted-user-management).

---

## 1. OIDC Integration

Standard authorization-code flow with PKCE. There is no consent screen
(internal IdP), but the **consent prompt must be requested** — see [§1.2](#12-authorization-request).

### 1.1 Discovery

```
https://sso.corp.local/.well-known/openid-configuration
```

That is `{issuer}/.well-known/openid-configuration` — the address every
standard OIDC library derives from the issuer on its own. Configure your
library with the issuer `https://sso.corp.local` and **do not hardcode
endpoint paths**; the IdP serves the document at the issuer root precisely so
that issuer-only configuration works.

The same document is also served at `/oidc/.well-known/openid-configuration`.
Both return identical content.

> **Deployment dependency.** The issuer-root alias must be routed by whatever
> proxy terminates TLS in front of the IdP, and that proxy must forward plain
> HTTP to the edge nginx (which routes `/oidc/` and `/.well-known/` separately,
> preserving the `X-Forwarded-Proto: https` header). If discovery returns `404`
> or an HTML page, that route is missing — see [docs/12](./12-deploy-runbook.md).
> The bundled `deploy/edge.nginx.conf` includes it.

Endpoint URLs in the document are HTTPS and match the table below. Prefer
discovery; the table is a summary and the document wins if they disagree.

| Endpoint | Path |
| --- | --- |
| Authorization | `/oidc/auth` |
| Token | `/oidc/token` |
| JWKS | `/oidc/jwks` |
| UserInfo | `/oidc/me` |
| End session (logout) | `/oidc/session/end` |

There is **no `/oidc/revocation` endpoint** — token revocation is disabled on
this IdP and the discovery document omits `revocation_endpoint`. To end a
session, use the end-session endpoint ([§1.7](#17-logout)). Do not code against
an RFC 7009 revocation call.

Supported scopes are `openid`, `profile`, `email`, `offline_access`. A standard
library that discovers the issuer will see exactly these.

Issuer: `https://sso.corp.local` — exact string match on `iss`. No trailing
slash.

`/.well-known/openid-configuration` (issuer root) and
`/oidc/.well-known/openid-configuration` both serve the document.

### 1.2 Authorization request

Required parameters:

| Param | Value |
| --- | --- |
| `response_type` | `code` |
| `client_id` | your clientId |
| `redirect_uri` | must exactly match a registered URI |
| `scope` | `openid profile email offline_access` — see scope table below |
| `state` | CSRF token — you generate and verify |
| `nonce` | replay protection for the ID token — you generate and verify |
| `code_challenge` | `BASE64URL(SHA256(verifier))` |
| `code_challenge_method` | `S256` |
| `resource` | `https://sso.corp.local/rs/<your-namespace>` — **required**, see below |
| `prompt` | `consent` — **required when `offline_access` is scoped** |

Scopes:

| Scope | Effect |
| --- | --- |
| `openid` | required |
| `profile` | releases `preferred_username`, `name`, `auth_source` into the ID token |
| `email` | releases `email` into the ID token |
| `offline_access` | required for a refresh token |
| `<claim-scope>` | **optional widening** — see below; only if the IdP admin assigned this scope to your client |

Discovery advertises the four protocol scopes (`scopes_supported`). Claim
scopes are per-client assignments, not protocol scopes — request one by
adding its name to `scope` (e.g. `scope=openid profile email offline_access
combined`).

**Claim-scope widening (optional).** By default your access tokens carry
claims from YOUR service namespace only (`claims[]` filtered to `<ns>.*`).
If the admin assigned your client claim scopes (named bundles of service
namespaces — zero or many), you may request any subset of them by name to
also receive those namespaces' claims:
`allowed = your-namespace ∪ ⋃ scope.services` — the namespaces UNION across
every scope you request, for that token only. The granted names appear in
the token response's `scope` and the access token's `scope` claim, and
widening survives token refresh. Requesting a scope NOT assigned to your
client fails the authorization request with `400 invalid_scope` — fix your
configuration or ask the admin for the assignment.

**PKCE is mandatory for every client.** `S256` only; `plain` is rejected.

**`resource` is not optional.** All access tokens are JWTs whose `aud` is a
service namespace in the form `<issuer>/rs/<namespace>`. A request without
`resource` gets a token with no service audience, and **no `claims` array** —
your guard will authenticate the user but authorize nothing. The IdP also
rejects a `resource` whose path is not `/rs/<namespace>` with
`400 invalid_target`.

**`prompt=consent` is not a UX step.** Without it the IdP silently drops
`offline_access` from the granted scope, so you get no refresh token at all.
The IdP resolves the prompt internally and the user never sees a consent
page — but you must request it.

### 1.3 Code exchange

`POST /oidc/token`, `application/x-www-form-urlencoded`:

| Param | Value |
| --- | --- |
| `grant_type` | `authorization_code` |
| `code` | from the callback |
| `redirect_uri` | identical to the authorization request |
| `code_verifier` | the PKCE verifier |
| `resource` | same as the authorization request |

Client authentication: **`client_secret_basic`** (HTTP Basic,
`clientId:clientSecret`, base64). This is the only method enabled.

Response contains `access_token`, `id_token`, `refresh_token`, `expires_in`,
`token_type`.

**Validate the `id_token` before trusting it** (OIDC Core §3.1.3.7): verify
its signature against the issuer keyset, `iss` = the issuer, `aud` = **your
client_id** (not the resource indicator — that is the access token's
audience), `exp`/`iat` with a small skew allowance, and the `nonce` claim
must equal the value you sent in the authorization request. The nonce
comparison is what proves this id_token was minted for THIS login — reject
on mismatch (replay/substitution) and keep no session.

Authorization codes are single-use with a 60-second lifetime.

### 1.4 Access token

A signed JWT. Verify against `/oidc/jwks`. Validation checklist:

| Check | Rule |
| --- | --- |
| header `typ` | `at+jwt` (RFC 9068) — required; stops a token minted for another purpose being replayed as an access token |
| `iss` | `=== https://sso.corp.local` |
| `aud` | `=== https://sso.corp.local/rs/<your-namespace>` |
| `exp` / `nbf` | standard; 5 s clock skew is reasonable |
| `sub` | the user's stable IdP id. **Key your local records on this.** |
| `sid` | IdP session id — needed for the deny-cache ([§1.8](#18-back-channel-logout)) |
| `claims` | array of granted claims, see [§1.5](#15-claims-in-the-token) |

Signature algorithm: **ES256** (default with the JWKS keyset). Resolve the
keyset URL from the discovery document's `jwks_uri` rather than hardcoding
the path; cache the keyset and refresh by `kid`; keys rotate
([docs/11](./11-jwks-rotation-runbook.md)).

Access token TTL: **10 minutes** by default. Do not treat it as long-lived
identity state.

The token response's `scope` field reflects what was granted — including
`offline_access` when a refresh token was issued. Check it rather than
assuming.

The `id_token` carries `preferred_username`, `name`, `email`, `auth_source`
when the corresponding scopes were requested (`profile`, `email`). Use the ID
token for display identity at login; use the access token for authorization on
every request.

### 1.4.1 UserInfo

`GET /oidc/me` with `Authorization: Bearer <access_token>` returns the
user's identity as JSON — the same call a standard OIDC library makes after
the code exchange.

| Scope requested | Claims returned |
| --- | --- |
| `openid` | `sub` |
| + `profile` | `preferred_username`, `name`, `auth_source` |
| + `email` | `email` (omitted when the user has none) |

Any access token from this IdP works here, including the normal
resource-indicator tokens whose `aud` names your service. (The provider's
built-in UserInfo would reject those — it requires an audience-less token —
so this endpoint is served by the IdP directly.)

Errors follow RFC 6750: `401` + `WWW-Authenticate` for a missing, invalid,
expired, or revoked token; `403 insufficient_scope` when the token lacks
`openid`. A revoked session invalidates its tokens immediately.

Prefer the `id_token` for login-time identity and this endpoint for a
server-side refresh of profile data; do not poll it per request — `claims[]`
in the access token is what authorization should read.

The endpoint returns the IdP's status and JSON body verbatim — handy for
confirming what your own client should receive.

### 1.5 Claims in the token
The `claims` array carries what this user was granted, **already filtered to
your namespace** and **reduced to its minimal equivalent form** at token mint:
when the user's effective grants cover every approved catalog action of a
controller, the token carries `service.controller`; when they cover every
approved controller of a service, it carries `service`; incomplete coverage
stays as individual action keys. Example:

```json
{
  "sub": "0c8f…",
  "sid": "abc123…",
  "aud": "https://sso.corp.local/rs/inventory",
  "claims": ["inventory", "inventory.products.list"]
}
```

Authorize with **dot-boundary prefix matching**. `inventory` covers every
`inventory.*` claim; `inventory.products` covers `inventory.products.*`. Never
use a bare `startsWith` — `inventory` must not match `inventory2`.

```
match(granted, required):
  parts = required.split('.')
  for depth from parts.length down to 1:
    if parts[0..depth].join('.') in granted: return true
  return false
```

Because the reduction is equivalent under this matcher, **no client change is
needed**: check actions as usual and they match whether the token carries a
wildcard or the individual leaves. A wildcard additionally covers actions you
deploy later without an admin regrant.

The `claims` array reflects grants **at token-issue time**. A grant or
revocation in the admin console takes effect on the user's next token — either
the next refresh, or `iam.user.claims.updated` on the broker ([§2.3](#23-consuming-idp-events))
if you want to react sooner.

### 1.6 Refresh

`POST /oidc/token`, `client_secret_basic`:

| Param | Value |
| --- | --- |
| `grant_type` | `refresh_token` |
| `refresh_token` | current token |
| `resource` | same value as before |

Send the same `resource` on refresh, or the new access token can lose its
service audience.

**Rotation is strict and unconditional.** Every refresh consumes the token and
returns a replacement. The old token is dead immediately.

> **You must persist the replacement token atomically before using the new
> access token.** If you drop it, the user must log in again.

> **A replayed refresh token revokes the entire token family.** The IdP treats
> any reuse of a consumed token as theft: the refresh fails, all descendant
> tokens die, the session is killed, and a security event is raised. It cannot
> tell a retry from an attacker.

Consequence — **you must serialize refresh per token**:

- One refresh attempt in flight per refresh token, per user.
- If your service runs more than one replica, that serialization must be
  shared (a lock in your session store), or the user must be pinned to one
  replica.
- Retry after a network error is **dangerous**: if the response was lost in
  transit, the token was already consumed. Distinguish "request never reached
  the IdP" from "response lost" if you can; when you can't, fail the request
  and send the user to login rather than retrying blindly.

This is the sharpest operational edge in the whole integration. Get it right
before scaling your service past one instance.

Refresh token TTL: **14 days**. IdP session TTL: **7 days** — a refresh
after the session is gone fails regardless of the refresh token's own expiry.

### 1.7 Logout

- **RP-initiated logout** — redirect the BROWSER (a full navigation, not a
  `fetch`) to `/oidc/session/end` with `client_id` and
  `post_logout_redirect_uri` (must be registered). This ends the IdP session,
  which kills every refresh family for it and triggers back-channel logout to
  the session's clients. `id_token_hint` is accepted instead of `client_id`,
  but it must be a valid id_token — an expired one makes logout fail exactly
  when the user wants out.
- **Deleting only your own cookie is not a logout.** The IdP session survives,
  so the user's next "Sign in with SSO" silently re-authenticates as the same
  person. If that is what your users see after signing out, your app skipped
  end-session.
- The provider shows a confirmation page and then needs `POST
  /oidc/session/end/confirm` with its `xsrf` token, so do not try to call this
  with an API client — the redirect chain expects a browser. The IdP admin
  console's **Logout** setting picks the page: `all-apps` (default —
  unconditional sign-out; with a valid `id_token_hint` the page auto-submits,
  so the user only sees a brief "please wait" hop) or `choice` ("sign out of
  everything" or "stay signed in", where staying drops only your grant and
  keeps the IdP session). Send `id_token_hint` on logout so the `all-apps`
  flow can skip the click.
- **Revoking a single token** is not available: the RFC 7009 revocation
  endpoint is disabled on this IdP. If you need "this user is signed out,"
  that is end-session (self-service) or an admin action in the IdP console.

**To sign in as a different user**, sign out at the IdP (above), then start a
new authorization. `prompt=login` on an authorization request forces
re-authentication without ending the session — useful when you want to switch
accounts but the previous session should otherwise stay valid.

### 1.8 Back-channel logout

Optional but recommended. The IdP notifies your service server-side whenever
the IdP session dies (RP-initiated logout, admin session revoke, user
disable, or refresh-token replay). It **POSTs** a signed `logout_token` to
every URI registered in your `backchannelLogoutUris` — no browser involved.

Request: `POST <registered backchannelLogoutUri>`,
`application/x-www-form-urlencoded`:

```
logout_token=<JWT>
```

`logout_token` is an **ES256** JWT signed with the same IdP keystore as
access tokens — verify it against `/oidc/jwks` (same cached keyset, refresh
by `kid`). Claims:

| Claim | Value |
| --- | --- |
| `iss` | `https://sso.corp.local` (exact) |
| `aud` | **your client_id** |
| `sub` | the user's stable IdP id |
| `sid` | the IdP session id that died — matches `sid` in the user's access tokens |
| `iat` / `jti` / `exp` | issuance time, unique id, 2-minute expiry |
| `events` | `{ "http://schemas.openid.net/event/backchannel-logout": {} }` |

Validation checklist (OIDC Back-Channel Logout 1.0 §2.6):

1. Verify the signature against `/oidc/jwks`; check `iss` and `aud` = your
   `client_id`.
2. Check `events` contains the backchannel-logout event URI.
3. Check `iat` is recent and `jti` was not already processed (replay guard).
4. Check `sid`: kill that session's local state (cookies / session store) and
   add `sid` to your deny-cache.
5. Respond `200` (any `2xx`). The IdP records delivery failures in its audit
   trail and treats delivery as best-effort — it never retries or blocks the
   revoke. A missed push is covered by the broker's `iam.session.revoked`
   event and access-token expiry ([§2.3](#23-consuming-idp-events)).

Login and logout tokens are distinct: if you cannot process the token, still
return `200` only after you verified it; if verification fails, respond `400`
and drop it.

---

## 2. Claims Broker

RabbitMQ. Two purposes: **you publish your claim catalog**, and **you receive
revocations**.

If you skip this section, everything in [§1](#1-oidc-integration) still works;
you just won't be in the catalog and won't get sub-second revocation.

### 2.1 Topology

The IdP owns exactly one durable **topic** exchange and one inbound queue.
The broker is a shared RabbitMQ instance, so each service owns its own
exchange — the IdP's is `idp` (asserted automatically on connect). Existing
clients previously pointing at an `iam` exchange must bind their queue to
`idp`; routing keys are unchanged.

```
Exchange:  idp        type=topic    durable=true

IdP inbound:
  queue  idp.iam      durable=true
  bound: iam.claims.#            (you publish here — routing key = event name)
  bound: iam.user.claims.granted (denied by policy; see §2.5)

Your inbound:
  queue  idp.<namespace>.iam     durable=true
  bound: iam.session.revoked
  bound: iam.user.claims.updated
```

Notes that matter:

- **Routing key = the event name verbatim.** Not `<domain>.<event>`, not a
  dotted variant. `iam.session.revoked` is published with routing key
  `iam.session.revoked`.
- **Declare your queue as `idp.<your-namespace>.iam`**, durable. The namespace is
  your `serviceNamespace` from registration ([§0](#0-registration)), not your
  `clientId` — they usually match, but the namespace is what the IdP routes
  claims by. The `idp.` prefix keeps the queue unique on the shared broker.
- **Bind only the two events you consume.** The IdP publishes `iam.session.revoked`
  and `iam.user.claims.updated`; no other service events exist.
- Messages are published `persistent: true`, `contentType: application/json`.
- If you use a different broker product, the contract is AMQP 0-9-1 topic
  semantics; anything else is unsupported.

### 2.2 Signing

Every message is a signed envelope:

```json
{
  "event": "iam.claims.catalog.sync",
  "client": "inventory",
  "emittedAt": "2026-12-06T09:15:00.000Z",
  "payload": { "claims": [{ "claim": "products/list", "title": "List products" }] },
  "signature": "9f2c…"
}
```

`signature` = **HMAC-SHA256**, lowercase hex, over the **canonical JSON** of:

```json
{ "event": …, "client": …, "emittedAt": …, "payload": … }
```

Treat `signature` as absent when computing it — never sign over it.

**Canonical JSON is defined here; it is not whatever your language produces by
default.** To build it:

- object keys sorted **by UTF-16 code unit** (byte-wise for ASCII keys, which
  all keys here are)
- no insignificant whitespace — no spaces after `:` or `,`
- arrays keep their order
- strings escaped per JSON spec; `null` is the literal `null`
- recursive — nested objects are canonicalised the same way

Working pseudo-code:

```
canonical(v):
  if v is null or not an object/array: return json_encode(v)
  if v is array:                       return "[" + join(",", map(canonical, v)) + "]"
  keys = sort(keys(v))
  return "{" + join(",", [ json_encode(k) + ":" + canonical(v[k]) for k in keys ]) + "}"

signature = hex( hmac_sha256( brokerKey, canonical({event, client, emittedAt, payload}) ) )
```

Two rules that cause the most integration bugs:

1. **`payload` is canonicalised as data, not as a pre-serialised string.** Do
   not hash a JSON string you already built — parse/build the structure and
   canonicalise it.
2. **Key order inside `payload` matters** because it is sorted. Get the sort
   right or the signature won't verify.

Your `brokerKey` is issued by the IdP ([§0](#0-registration)): generated at
registration and returned once, rotatable via the admin console or
`POST /api/Clients/:id/rotate-broker-key`. The IdP's own signing key — used
to verify messages **it** sends you — is a separate shared secret
(`BROKER_IDP_KEY` in the IdP's environment). The IdP operator provides it
out of band; there is no endpoint to fetch it. Both sides verify; neither
trusts payload content over the signature.

### 2.3 Consuming IdP events

Verify **before** acting, in this order:

1. `signature` verifies against the IdP's public key → otherwise drop.
2. `emittedAt` is within **5 minutes** of now → otherwise drop (stale replay).
3. `event` is one you bound → otherwise drop.

| Event | Payload | What to do |
| --- | --- | --- |
| `iam.session.revoked` | `{ "sid": "…", "sub": "…" }` | Add `sid` to a deny-cache. Reject any request whose token carries that `sid`. |
| `iam.user.claims.updated` | `{ "sub": "…" }` | Invalidate cached profile/claims for this user; re-read on next request. |

**Why the deny-cache matters.** A revoked user's access token is still
cryptographically valid until `exp` (10 minutes). The broker event is what
closes that window to seconds. Keep the entry at least as long as the access
token TTL — 15 minutes is a safe bound.

Consumers must be **idempotent**: duplicate deliveries are possible, and
acting twice must be harmless.

Acknowledge only after applying the event. On a verification failure, drop the
message — do not requeue, it will never become valid.

### 2.4 Claim namespaces

**You publish bare claims. The IdP owns the prefix.**

```json
{ "claim": "products/list", "title": "List products" }
```

`controller/action`, exactly one slash, lowercase, no dots. The IdP composes
`<your-namespace>.products.list` from your **verified** client row.

Never send a qualified key (`inventory.products.list`) or a namespace — a
dotted string is rejected rather than reinterpreted, and a namespace in a
payload is never trusted.

Payload shape for `iam.claims.catalog.sync`:

```json
{
  "claims": [
    { "claim": "products/list",  "title": "List products" },
    { "claim": "products/delete","title": "Delete a product" }
  ]
}
```

| Field | Required | Rules |
| --- | --- | --- |
| `claim` | yes | `^[a-z0-9][a-z0-9_-]*/[a-z0-9][a-z0-9_-]*$` |
| `title` | no | Human-readable, shown in the admin console |

Publish this **at startup** and **hourly** as a heartbeat. The IdP reconciles
to your latest declaration: claims you stop declaring are retired (scoped to
broker-sourced entries only). It is a full declaration, not a delta — send the
complete list every time.

Catalog entries are **immediately grantable** once published. There is no
approval queue. Publishing a claim does *not* grant it to anyone; an admin must
still grant it in the console.

### 2.5 What you may not do

`iam.user.claims.granted` is **denied by policy**. Services describe what
claims *exist*; they never say who *holds* them over the broker. Publishing a
denied event is recorded as a rejected audit row and ignored.

Grants are made in one of three ways:

- an **admin** in the IdP console;
- an **AD group rule** applied at login;
- a **trusted client** through the Service API's replace-exact write
  ([§3.3](#33-trusted-writes-claims)) — trust is granted by an admin and
  scoped to the client's own namespace and related users.

If your integration design depends on granting claims over the broker, it is
wrong — redesign it around the Service API or the console.

### 2.6 Failure semantics

| Situation | Behaviour |
| --- | --- |
| You stop publishing | Your catalog entries persist until an admin retires them. There is no expiry timer. |
| You miss a `iam.session.revoked` | The user stays authorized until access-token `exp` (10 min). The IdP also POSTs back-channel logout if you registered a URI. |
| Broker unavailable | The IdP is unaffected. Your publishes are lost (fire-and-forget) — publish again on reconnect. |
| Signature wrong | Message dropped. Usually tail mismatch or wrong canonicalisation, not a real attack. |

---

## 3. Service API (`/svc/me`)

REST surface for registered clients, authenticated with **HTTP Basic
`clientId:clientSecret`** — the same pair as `client_secret_basic`, over TLS.
The IdP resolves the client row and derives your **namespace** and **trusted**
flag from it; nothing in the URL or body can widen them. A public Swagger of
exactly this surface is served at `GET /docs`.

Two capability tiers:

- **reads** — open to every registered client, scoped to your namespace;
- **writes** — **trusted clients only** (`OidcClient.trusted`, flipped by an
  admin in the console; a client can never set it itself). Untrusted writes
  return `403`. Namespace memberships themselves are console-only.

### 3.1 Read endpoints

| Method | Path | Returns |
| --- | --- | --- |
| `GET` | `/api/svc/me/users?page=&pageSize=` | Namespace members, paged (`pageSize` ≤ 100) |
| `GET` | `/api/svc/me/catalog` | Your approved catalog entries (namespace-prefixed) |
| `GET` | `/api/svc/me/users/:userId/claims` | A related user's claims in your namespace, with provenance |
| `GET` | `/api/svc/me/roles` | Roles bound to your namespace |
| `GET` | `/api/svc/me/users/:userId/roles` | A related user's roles in your namespace |

`GET /api/svc/me/users` item shape:

```json
{
  "id": "0c8f…", "username": "jdoe", "email": "jdoe@corp.local",
  "displayName": "Jane Doe", "source": "ad",
  "status": "active", "adEnabled": true,
  "namespaceStatus": "active", "effectiveStatus": "active",
  "memberSince": "2026-12-01T…"
}
```

Treat a user as allowed only when `status === "active"` **and** `adEnabled`
is not `false` **and** `namespaceStatus === "active"` (equivalently
`effectiveStatus === "active"`). `status` is the global account flag;
`namespaceStatus` is this client's own membership status. A per-namespace
disable blocks only that namespace — the user stays usable in other
namespaces. A non-member user id on any per-user read returns `401` (no
existence oracle).

`GET /api/svc/me/users/:userId/claims` returns
`{ userId, username, displayName, status, namespaceStatus, directClaims,
claims: [{ claimKey, sourceType, sourceId, sourceName, grantedBy, reason,
createdAt }] }` — your namespace only. `directClaims` is the normalized
direct-user pattern that can be round-tripped to the write endpoint.
`claims` preserves each matching direct, role, group-claim, and group-role
contribution, including duplicates, so overlapping access remains visible.

`GET /api/svc/me/roles` returns
`[{ id, name, namespace, description, claims: string[], userCount, createdAt, updatedAt }]`.

### 3.2 Role management (trusted clients)

A role is a named collection of claim keys bound to a single namespace
([docs/04](./04-claims-and-authorization-model.md)). A trusted client manages
roles only in its own namespace; foreign claim keys are `400`, foreign role
ids are `404` (they do not exist for this client).

| Method | Path | Body / effect |
| --- | --- | --- |
| `POST` | `/api/svc/me/roles` | `{ name, claimKeys: string[], description? }` — every key must be your namespace + approved catalog. The stored name is namespaced as `<serviceNamespace>_<name>` (idempotent). `201` |
| `PATCH` | `/api/svc/me/roles/:roleId` | `{ name?, description? \| null }` — edit metadata. A renamed role is namespaced the same way. |
| `PUT` | `/api/svc/me/roles/:roleId/claims` | `{ claimKeys: string[], expectedClaims?: string[] }` — replace the complete role pattern; an empty list clears it while retaining the role namespace and assignments. |
| `DELETE` | `/api/svc/me/roles/:roleId` | Delete; holders lose its keys (assignments cascade). `204` |
| `POST` | `/api/svc/me/roles/:roleId/assign` | `{ userIds: string[], reason? }` → `{ assigned, assignedIds, skipped: [{ userId, reason }] }` |
| `DELETE` | `/api/svc/me/roles/:roleId/assign/:userId` | Unassign one related user. `204` |

Assignment is limited to related (namespace-member) active users. Non-related
and unknown user ids receive the **same** skip reason (`"user is not related
to this service"`), so the response cannot be used to probe outside your
namespace. Provenance is recorded as `svc:<clientId>` on role claim rows
(`addedBy`) and assignments (`assignedBy`).

### 3.3 Trusted writes: direct claims

`PUT /api/svc/me/users/:userId/claims`, body
`{ "claims": string[], "expectedClaims"?: string[] }`.

Semantics are **replace-exact** for the user's direct source in your
namespace. Direct grants in other namespaces and all role/group-sourced
claims remain untouched. The server validates all submitted keys and removes
descendants covered by an explicit ancestor before saving. A submitted
`["inventory", "inventory.orders", "inventory.orders.read"]` is stored as
`["inventory"]`; complete leaf sets remain leaves for token-time reduction.
Response: `{ userId, namespace, claims, added, removed, kept }`, provenance
`svc:<clientId>`. `expectedClaims` is an optional normalized baseline; a
stale baseline returns `409`.

Guardrails: own-namespace keys only, approved catalog leaves only, the target
must hold the namespace membership and be `active` (otherwise `404`/`400`).

### 3.4 Trusted user management

Trusted clients can create local users and change local passwords inside
their own namespace. The namespace is always derived from the authenticated
client row — never from the request body.

| Method | Path | Body / effect |
| --- | --- | --- |
| `POST` | `/api/svc/me/users` | `{ username, password, email?, displayName? }` — creates a LOCAL user with a permanent password and **exactly** this client's namespace membership. The stored username is namespaced as `<serviceNamespace>_<username>` (an already-prefixed name is not doubled). `201` returns `{ id, username, email, displayName, source, status, namespaces }`. Duplicate username → `409`. |
| `PATCH` | `/api/svc/me/users/:userId/password` | `{ password }` — changes the password (permanent) of a LOCAL user holding this client's namespace. Unknown/non-member → `404` (identical message — no existence oracle); AD user → `409`. |
| `PATCH` | `/api/svc/me/users/:userId/status` | `{ status: "active" \| "disabled" }` — **changes ONLY this client's namespace membership status**. Other namespaces and the global account status are untouched. Returns `{ userId, namespace, status }`. Unknown/non-member → `404` (same message). A global/AD disable always wins: enabling a membership never overrides `status="disabled"` or `adEnabled=false`. |

Guardrails:
- Creation always sets `source='local'`, `createdBy='svc:<clientId>'`, and one
  membership row in the client's namespace (`assignedBy='svc:<clientId>'`).
  The stored username is prefixed with the client's namespace
  (`<serviceNamespace>_<username>`; idempotent if already prefixed), so two
  clients creating the same bare name never collide.
  Clients cannot add other namespaces or edit profile fields after creation.
- Password change requires the target user to hold the client's namespace.
  Any trusted client whose namespace the user holds may change it — including
  namespaces shared with another client or the admin console.
- Status changes are scoped to the client's own namespace membership. The
  client cannot change `User.status`, cannot touch another namespace, and
  cannot override a global/AD disable. Re-disabling is allowed only while the
  user is globally active.
- AD accounts are read-only here for profile/password (password managed in
  AD), but per-namespace status applies to both sources.
- Only the console admin can move namespaces or edit a user afterwards.

### 3.5 Error summary

| Status | Meaning |
| --- | --- |
| `401` | Missing/wrong Basic credentials; non-member user on a per-user read |
| `403` | Write attempted by an untrusted client |
| `404` | Unknown or foreign role id; non-member user target; non-holder unassign |
| `409` | Duplicate username on user creation; AD user password change |
| `400` | Invalid claim key, foreign namespace, key not in approved catalog, bad body |

---

## 4. Deployment checklist

Before going live:

- [ ] `redirectUris` are exact and HTTPS.
- [ ] You send `resource` on **both** the authorization and token requests —
      including refresh.
- [ ] You send `prompt=consent` whenever `offline_access` is in scope.
- [ ] You verify the token response's `scope` contains `offline_access` before
      relying on the refresh token being long-lived.
- [ ] PKCE `S256` on every login; state and nonce verified on callback.
- [ ] Access tokens validated on `iss`, `aud`, `exp`, signature.
- [ ] Claim matching is dot-boundary prefix, not `startsWith`.
- [ ] Refresh is serialized per token across **all** replicas, and the
      replacement is persisted atomically.
- [ ] `sid` deny-cache wired, with a TTL ≥ access-token TTL.
- [ ] You do **not** call an RFC 7009 revocation endpoint (it is disabled).
- [ ] Your broker queue is declared durable and bound to both IdP events.
- [ ] Canonical JSON verified against a known-good signature (see below).
- [ ] Back-channel logout endpoint implemented if the URI is registered
      ([§1.8](#18-back-channel-logout)).

### Verifying your JSON canonicalisation

Before wiring the broker, confirm your canonical JSON against a fixture. With
`brokerKey = "test-key"`:

```json
{
  "event": "iam.claims.catalog.sync",
  "client": "inventory",
  "emittedAt": "2026-12-06T09:15:00.000Z",
  "payload": { "claims": [ { "title": "List products", "claim": "products/list" } ] }
}
```

must canonicalise to exactly:

```
{"client":"inventory","emittedAt":"2026-12-06T09:15:00.000Z","event":"iam.claims.catalog.sync","payload":{"claims":[{"claim":"products/list","title":"List products"}]}}
```

Note `payload`'s keys came in as `title` then `claim` and are **sorted** to
`claim` then `title`. If your output differs here, stop and fix it — nothing
downstream will verify.

The expected signature for that fixture with `brokerKey = "test-key"` is:

```
ac37c25aef2b7afeea3aee211f975b693c22282039e81941eee83c74ce4f3895
```

If your canonicalisation and HMAC agree on both strings, the signing half of
the integration is correct.

---

## 5. Working examples

There is no client SDK or in-repo fixture app. The IdP itself is the
reference: read the integration-relevant pieces here.

| Spec section | Example |
| --- | --- |
| §1.2–1.3 authorization + code exchange | `apps/idp-api/test/oidc-contract.e2e-spec.ts`, `apps/idp-api/test/support/fixture-clients.ts` |
| §1.4–1.5 token verification + claim matching | `apps/idp-api/src/common/utils/claims.ts` (`hasClaim`) |
| §1.4.1 UserInfo | `apps/idp-api/src/modules/identity/services/oidc-userinfo.service.ts` |
| §1.6 refresh | `apps/idp-api/test/phase4.e2e-spec.ts` (`refresh_token` rotation/replay) |
| §1.6 deny-cache | see §2.3 |
| §1.8 back-channel logout | IdP side is `backchannel-logout.service.ts` |
| §2.4 catalog publish | the IdP side is `broker.contracts.ts` |
| §3 Service API | `skills/idp-svc-api/SKILL.md` (served at `GET /api/skills`), public Swagger at `/docs` |

These specs are **contracts, not a library** — deliberately hand-rolled with
plain `fetch` + `jose` so they exercise the same surface an external team does.
Copy the patterns, not the code: this document is authoritative, and where an
example disagrees with it, the document is correct.

For the signing half of the integration, use the fixture in
[§4](#verifying-your-json-canonicalisation) rather than any implementation
here — it is derived from the IdP's own signer and is the only value both
sides must agree on.
