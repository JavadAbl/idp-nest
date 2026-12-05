/**
 * Broker event contracts (docs/04 "The claims broker").
 *
 * Every message on the broker is a signed envelope:
 *
 *   { event, client, emittedAt, payload, signature }
 *
 * - `signature` = HMAC-SHA256 over the canonical JSON of
 *   `{ event, client, emittedAt, payload }` with the publisher's broker key
 *   (OidcClient.brokerKey; provenance is proven before events apply).
 * - `client` is the publisher's registered `clientId` — NOT a namespace.
 *   Clients never know or send a namespace: they declare what they expose
 *   (`controller/action`) and the IdP composes the qualified key from the
 *   service name on the verified OidcClient row. A client therefore cannot
 *   reach another service's namespace even if it tries.
 * - Services may NOT grant claims to users: `iam.user.claims.granted` is
 *   denied (DENIED_SERVICE_EVENTS). Grants are made in the admin console.
 * - Events older than MAX_AGE are rejected (freshness), and duplicate
 *   (event, client, emittedAt) deliveries are tolerated — consumers are
 *   idempotent upserts.
 */

export type BrokerEventName =
  | 'iam.claims.catalog.sync' // client → IdP: "here is my claim catalog"
  | 'iam.user.claims.granted' // RETIRED (see DENIED_SERVICE_EVENTS)
  | 'iam.session.revoked' // IdP → services: kill this sid's deny-cache entry
  | 'iam.user.claims.updated'; // IdP → services: flush cached profiles

/** Inbound events a service may publish (verified against the broker key). */
export const SERVICE_PUBLISHED_EVENTS: readonly BrokerEventName[] = [
  'iam.claims.catalog.sync',
];

/**
 * Events that used to be accepted but are now denied by policy. Grants are
 * made in the admin console ONLY — a service may describe what claims EXIST
 * (catalog sync), never who holds them. These names stay in the union and
 * on the queue bindings on purpose: a legacy or compromised client that
 * still publishes one gets a rejected BrokerEvent audit row instead of
 * disappearing into an unroutable message.
 */
export const DENIED_SERVICE_EVENTS: readonly BrokerEventName[] = ['iam.user.claims.granted'];

/**
 * A catalog sync payload carries BARE claims — `controller/action`, with no
 * service prefix. The IdP prefixes each one with the publishing client's
 * service name; see `qualifyClaim`.
 */
export interface CatalogSyncPayload {
  claims: Array<{ claim: string; title?: string }>;
}

export interface SessionRevokedPayload {
  sid: string;
  sub: string;
}

export interface UserClaimsUpdatedPayload {
  sub: string;
}

export type BrokerEventPayload =
  | CatalogSyncPayload
  | SessionRevokedPayload
  | UserClaimsUpdatedPayload;

export interface BrokerEnvelope<T = BrokerEventPayload> {
  event: BrokerEventName;
  /** Publisher's registered clientId; null for IdP-emitted events. */
  client: string | null;
  emittedAt: string; // ISO-8601
  payload: T;
  signature?: string; // hex; required on the wire, omitted on IdP-internal calls
}

/**
 * The verified publisher, resolved from the OidcClient row that owned the
 * broker key used to check the signature. Consumers receive this alongside
 * the envelope so they can trust the namespace instead of the payload.
 */
export interface PublisherIdentity {
  clientId: string;
  clientName: string;
  serviceNamespace: string;
}

/** Events must be younger than this to be accepted (replay/freshness window). */
export const BROKER_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * Canonical JSON: sorted keys, no insignificant whitespace — the exact byte
 * sequence both sides hash. Recursive and stable for JSON-shaped values.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

import { createHmac, timingSafeEqual } from 'node:crypto';

export function signEnvelope(
  envelope: Omit<BrokerEnvelope, 'signature'>,
  key: string,
): string {
  const material = canonicalJson({
    event: envelope.event,
    client: envelope.client,
    emittedAt: envelope.emittedAt,
    payload: envelope.payload,
  });
  return createHmac('sha256', key).update(material).digest('hex');
}

export function verifyEnvelopeSignature(
  envelope: BrokerEnvelope,
  key: string,
): boolean {
  if (!envelope.signature) return false;
  const expected = signEnvelope(
    {
      event: envelope.event,
      client: envelope.client,
      emittedAt: envelope.emittedAt,
      payload: envelope.payload,
    },
    key,
  );
  // Constant-time compare — signatures must not leak timing.
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(envelope.signature, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Freshness check — stale events are rejected, not applied. */
export function isEnvelopeFresh(envelope: BrokerEnvelope, now = Date.now()): boolean {
  const emitted = Date.parse(envelope.emittedAt);
  if (Number.isNaN(emitted)) return false;
  return now - emitted <= BROKER_MAX_AGE_MS;
}
