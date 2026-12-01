/**
 * Broker event contracts (docs/04 "The claims broker").
 *
 * Every message on the broker is a signed envelope:
 *
 *   { event, service, emittedAt, payload, signature }
 *
 * - `signature` = HMAC-SHA256 over the canonical JSON of
 *   `{ event, service, emittedAt, payload }` with the publisher's broker key
 *   (OidcClient.brokerKey; services prove provenance before events apply).
 * - `service` is the PUBLISHER's namespace. Broker security rule 1
 *   (namespace ownership): a service may only register or grant claims
 *   inside its own `service.*` namespace — verified on every inbound event.
 * - Events older than MAX_AGE are rejected (freshness), and duplicate
 *   (event, service, emittedAt) deliveries are tolerated — consumers are
 *   idempotent upserts.
 */

export type BrokerEventName =
  | 'iam.claims.catalog.sync' // service → IdP: "here is my claim catalog"
  | 'iam.user.claims.granted' // service → IdP: business-driven binding
  | 'iam.session.revoked' // IdP → services: kill this sid's deny-cache entry
  | 'iam.user.claims.updated'; // IdP → services: flush cached profiles

/** Inbound events a service may publish (verified against the broker key). */
export const SERVICE_PUBLISHED_EVENTS: readonly BrokerEventName[] = [
  'iam.claims.catalog.sync',
  'iam.user.claims.granted',
];

export interface CatalogSyncPayload {
  claims: Array<{ key: string; title?: string }>;
}

export interface UserClaimsGrantedPayload {
  user: { sub: string };
  claims: string[];
  grantedBy: string;
  reason?: string;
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
  | UserClaimsGrantedPayload
  | SessionRevokedPayload
  | UserClaimsUpdatedPayload;

export interface BrokerEnvelope<T = BrokerEventPayload> {
  event: BrokerEventName;
  /** Publisher's service namespace; null for IdP-emitted events. */
  service: string | null;
  emittedAt: string; // ISO-8601
  payload: T;
  signature?: string; // hex; required on the wire, omitted on IdP-internal calls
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
    service: envelope.service,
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
      service: envelope.service,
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

/** Namespace ownership: every claim key in the payload must be `service.*`. */
export function claimsBelongToNamespace(claims: string[], namespace: string): boolean {
  return claims.every((key) => key === namespace || key.startsWith(`${namespace}.`));
}
