import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Broker event envelope — MIRROR of the IdP's
 * `src/common/infrastructure/broker/broker.contracts.ts`.
 *
 * A service signs its outbound events with the broker key the IdP issued
 * (OidcClient.brokerKey) and verifies IdP-emitted events (iam.session.revoked,
 * iam.user.claims.updated) with the IdP's public broker key. Canonical JSON
 * (sorted keys, no whitespace) is the exact byte sequence both sides hash.
 *
 * `client` carries this service's registered client_id — never a namespace.
 * Clients do not know their service namespace: they declare bare
 * `controller/action` claims and the IdP prefixes them with the service name
 * from the verified client row.
 */
export type BrokerEventName =
  | 'iam.claims.catalog.sync' // client → IdP: "here is my claim catalog"
  | 'iam.session.revoked' // IdP → services: kill this sid's deny-cache entry
  | 'iam.user.claims.updated'; // IdP → services: flush cached profiles

/** Bare claims: `controller/action`, no service prefix (the IdP adds it). */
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
  /** Publisher's registered client_id; null for IdP-emitted events. */
  client: string | null;
  emittedAt: string; // ISO-8601
  payload: T;
  signature?: string; // hex HMAC-SHA256
}

/** Events must be younger than this to be accepted (replay/freshness window). */
export const BROKER_MAX_AGE_MS = 5 * 60 * 1000;

/** Canonical JSON: sorted keys, no insignificant whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

export function signEnvelope(envelope: Omit<BrokerEnvelope, 'signature'>, key: string): string {
  const material = canonicalJson({
    event: envelope.event,
    client: envelope.client,
    emittedAt: envelope.emittedAt,
    payload: envelope.payload,
  });
  return createHmac('sha256', key).update(material).digest('hex');
}

export function verifyEnvelopeSignature(envelope: BrokerEnvelope, key: string): boolean {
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
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(envelope.signature, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Freshness check — stale events are ignored, not applied. */
export function isEnvelopeFresh(envelope: BrokerEnvelope, now = Date.now()): boolean {
  const emitted = Date.parse(envelope.emittedAt);
  if (Number.isNaN(emitted)) return false;
  return now - emitted <= BROKER_MAX_AGE_MS;
}
