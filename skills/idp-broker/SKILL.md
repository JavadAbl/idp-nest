---
name: idp-broker
description: Claims broker integration over RabbitMQ with the internal IdP: the idp topic exchange topology, queue idp.<namespace>.iam, the signed envelope with HMAC-SHA256 over canonical JSON (with the conformance fixture), publishing the claim catalog via iam.claims.catalog.sync, and consuming iam.session.revoked / iam.user.claims.updated into a deny-cache. Sub-skill of idp-client; load it when wiring catalog publishing or revocation events.
---

# Claims broker — RabbitMQ

This skill is self-contained and normative for the broker contract. Two
purposes: **you publish your claim catalog**, and **you receive revocations**.
Skipping the broker leaves OIDC working — but no catalog presence and no
sub-second revocation.

## Topology

The broker is shared across services, so each service owns its exchange —
the IdP's is `idp`.

```
Exchange:  idp        type=topic    durable=true
IdP inbound:  queue idp.iam   bound iam.claims.#, iam.user.claims.granted
Your inbound:  queue idp.<namespace>.iam (durable)  bound iam.session.revoked, iam.user.claims.updated
```

- Routing key = **event name verbatim** (`iam.session.revoked` is published
  with routing key `iam.session.revoked`).
- Queue name = `idp.<serviceNamespace>.iam` — the **namespace**, not clientId.
  The `idp.` prefix scopes the queue to the IdP on a shared broker, so it
  cannot collide with another service's queues.
- Messages: `persistent: true`, `contentType: application/json`. AMQP 0-9-1
  topic semantics only.

## Signed envelope

```json
{ "event": "iam.claims.catalog.sync", "client": "inventory",
  "emittedAt": "2026-12-06T09:15:00.000Z",
  "payload": { "claims": [{ "claim": "products/list", "title": "List products" }] },
  "signature": "9f2c…" }
```

`signature` = HMAC-SHA256, **lowercase hex**, over the **canonical JSON** of
`{event, client, emittedAt, payload}` (treat `signature` as absent when
computing it). Canonical JSON: recursively sort object keys by UTF-16 code
unit, no whitespace, arrays keep order — this is a spec, not whatever the
language's default serializer produces. Signing key: your `brokerKey`
(issued at registration). Verify inbound messages against the IdP's public
key (`BROKER_IDP_KEY`). Your `brokerKey` is generated at registration and
returned once with the create response; rotate it via the admin console or
`POST /api/Clients/:id/rotate-broker-key`. The IdP's `BROKER_IDP_KEY` is
shared out of band by the IdP operator — there is no endpoint to fetch it.

Conformance fixture (`brokerKey = "test-key"`):
```json
{"client":"inventory","emittedAt":"2026-12-06T09:15:00.000Z","event":"iam.claims.catalog.sync",
 "payload":{"claims":[{"claim":"products/list","title":"List products"}]}}
```
must produce signature `ac37c25aef2b7afeea3aee211f975b693c22282039e81941eee83c74ce4f3895`.
Note the payload's keys came in `title`,`claim` and are sorted to
`claim`,`title`. If your HMAC disagrees on this fixture, fix canonicalisation
before anything else.

## Publishing your catalog (client → IdP)

Event `iam.claims.catalog.sync`, payload:
```json
{ "claims": [ { "claim": "products/delete", "title": "Delete a product" } ] }
```
- `claim` is **bare** `controller/action` — exactly one slash, lowercase,
  matching `^[a-z0-9][a-z0-9_-]*/[a-z0-9][a-z0-9_-]*$`. Never qualified — the
  IdP composes `<namespace>.products.delete` from your verified client row;
  a dotted string is rejected, and a namespace in a payload is never trusted.
- Publish **at startup and hourly** (heartbeat). It is a **full declaration,
  not a delta** — send the complete list every time. Claims you stop declaring
  are retired (broker-sourced entries only; grants are kept for audit).
- Entries are **immediately grantable** — no approval queue — but publishing
  grants nothing; an admin (or a trusted client via `/svc/me`) still assigns
  them to users.

## Consuming IdP events (IdP → client)

Verify **before** acting: (1) `signature` verifies against the IdP's public
key, (2) `emittedAt` within 5 minutes of now, (3) the event is one you bound.
On failure: drop, do NOT requeue — it will never become valid. Acknowledge
only after applying. Be idempotent (duplicates are possible).

**This whole section is OPTIONAL.** A client may ignore broker events
entirely (and skip the deny-cache and any real-time push to its own frontend)
and simply rely on the access-token TTL: a revoked session's already-issued
access token stays cryptographically valid until its `exp` (10 min by
default), and the next refresh fails with `invalid_grant`. Consuming the
events only closes that window from minutes to seconds — it is a latency
optimisation, not a correctness requirement. Nothing in the IdP depends on a
client reacting. (The same applies to the optional frontend notification:
pushing the revocation to the user's browser in real time is the client's
own choice — a client can ignore it and let the TTL run out.)

| Event | Payload | Action |
| --- | --- | --- |
| `iam.session.revoked` | `{ "sid": "…", "sub": "…" }` | deny-cache the `sid` (TTL ≥ AT TTL, 15 min safe); reject tokens carrying it |
| `iam.user.claims.updated` | `{ "sub": "…" }` | invalidate that user's cached grants/profile; re-read on next request |

`iam.user.claims.granted` is **denied by policy** — services never grant;
publishing it lands as a rejected audit row. Grants are admin-console or
trusted-client REST only.

## Failure semantics

| Situation | Behaviour |
| --- | --- |
| You stop publishing | catalog entries persist until an admin retires them (no expiry timer) |
| You miss a revoke event | user stays authorized until AT `exp` (10 min); back-channel logout is the fallback |
| Broker down | IdP unaffected; your publishes are lost — republish on reconnect |
| Signature wrong | dropped — usually canonicalisation or tail mismatch, not an attack |
