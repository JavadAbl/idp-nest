import { createHmac } from 'node:crypto';
import { loadConfig } from '@/config';

/**
 * Broker publisher for the hr-portal dummy client (docs/04 "The claims
 * broker").
 *
 * The portal declares its claim catalog to the IdP over RabbitMQ, the same
 * production path a real service uses:
 *
 *   POST iam.claims.catalog.sync → topic exchange 'iam' (routing key = event
 *   name, matches the IdP's iam.claims.* binding on queue idp.iam)
 *
 * The envelope is HMAC-SHA256-signed with the OidcClient row's brokerKey
 * (seeded for hr-portal; the seed and this module share the HR_BROKER_KEY
 * default so they always pair). Two security properties from the contract:
 *
 * - the payload carries BARE claims ('controller/action') — the IdP composes
 *   the 'hr.' prefix from the verified publisher row, so a client can never
 *   reach into another namespace;
 * - emittedAt must be fresh (IdP rejects events older than 5 minutes), so
 *   it is stamped at publish time, never cached.
 *
 * Canonical JSON + signature must byte-match the IdP's implementation in
 * apps/idp-api/src/common/infrastructure/broker/broker.contracts.ts — same
 * sorted-keys serialization, same HMAC over {event, client, emittedAt,
 * payload}. The shape is part of the contract, not an implementation detail.
 */

/** The portal's claim catalog: what a service says it can gate on. */
export const HR_CATALOG: Array<{ claim: string; title: string }> = [
  { claim: 'employees/list', title: 'View employee directory' },
  { claim: 'employees/update', title: 'Update employee records' },
];

export interface PublishResult {
  /** claims that were declared, fully qualified by the IdP (hr.<claim>) */
  declared: string[];
  brokerUrl: string;
}

/** Canonical JSON: sorted keys, no whitespace — byte-identical to the IdP's. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

function signEnvelope(
  envelope: { event: string; client: string; emittedAt: string; payload: unknown },
  key: string,
): string {
  return createHmac('sha256', key).update(canonicalJson(envelope)).digest('hex');
}

/**
 * Publish the portal's catalog to the broker. One-shot connect/publish/close
 * per call — catalog syncs are rare (a click, or a service boot), so there
 * is no reason to hold a channel open.
 */
export async function publishCatalog(): Promise<PublishResult> {
  const config = loadConfig();
  const brokerUrl = process.env.BROKER_URL ?? 'amqp://localhost:5672';
  const brokerKey = process.env.HR_BROKER_KEY ?? 'hr-broker-key-123';

  const envelope = {
    event: 'iam.claims.catalog.sync',
    client: config.clientId,
    emittedAt: new Date().toISOString(),
    payload: { claims: HR_CATALOG },
  };
  const signature = signEnvelope(envelope, brokerKey);

  // amqplib is a server-only dependency; load it lazily so the client
  // bundle never tries to ship (or resolve) node-amqp bindings.
  const amqplib = (await import('amqplib')).default;
  const connection = await amqplib.connect(brokerUrl);
  try {
    const channel = await connection.createChannel();
    // The IdP declares exchange/queue at boot (amqp-broker.driver.ts); a
    // client-side assertExchange with { durable: true } is idempotent and
    // makes the button work even when it races the IdP's first boot.
    await channel.assertExchange('iam', 'topic', { durable: true });
    channel.publish(
      'iam',
      envelope.event, // routing key = full event name (binding: iam.claims.*)
      Buffer.from(JSON.stringify({ ...envelope, signature })),
      { persistent: true, contentType: 'application/json' },
    );
    await channel.close();
  } finally {
    await connection.close();
  }

  return { declared: HR_CATALOG.map((c) => `hr.${c.claim.replace('/', '.')}`), brokerUrl };
}
