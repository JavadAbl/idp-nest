import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import {
  BrokerEnvelope,
  BrokerEventName,
  DENIED_SERVICE_EVENTS,
  PublisherIdentity,
  SERVICE_PUBLISHED_EVENTS,
  isEnvelopeFresh,
  verifyEnvelopeSignature,
} from './broker.contracts.js';
import { type BrokerDriver, BrokerDriverToken } from './broker.driver.js';

/**
 * Broker orchestration (docs/04): signing on publish, verification on
 * consume, and the audit trail (BrokerEvent rows) for every message both ways.
 *
 * Drivers only move bytes (memory for dev/tests, amqplib for prod); ALL
 * security decisions live here — verify before apply, never in a driver.
 */
@Injectable()
export class BrokerService {
  private readonly logger = new Logger(BrokerService.name);

  /** Outbound subscribers (dev memory driver + E2E assertions hook in here). */
  private readonly outboundSubscribers = new Set<(env: BrokerEnvelope) => Promise<void> | void>();

  constructor(
    private readonly prisma: PrismaProvider,
    @Inject(BrokerDriverToken) private readonly driver: BrokerDriver,
  ) {}

  /**
   * Publish an IdP-emitted event (iam.session.revoked, iam.user.claims.updated).
   * IdP events are signed with the IdP's own key — services verify the same way.
   */
  async publish(
    event: BrokerEventName,
    payload: unknown,
    brokerKeyForServices: string,
  ): Promise<void> {
    const envelope: BrokerEnvelope = {
      event,
      client: null, // null ⇒ IdP-emitted
      emittedAt: new Date().toISOString(),
      payload: payload as BrokerEnvelope['payload'],
    };
    envelope.signature = (
      await import('./broker.contracts.js')
    ).signEnvelope(envelope, brokerKeyForServices);

    await this.record('outbound', envelope, true, undefined);

    await this.driver.publish(envelope);
    // The memory driver delivers via driver.subscribe; this local fan-out
    // guarantees IdP-side listeners (tests, admin SSE later) always see the
    // event even when the driver is a no-op stub in dev.
    for (const sub of this.outboundSubscribers) {
      try {
        await sub(envelope);
      } catch (err) {
        this.logger.warn(`outbound subscriber failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * Ingest a client-published event: verify signature, freshness, event
   * allow-list, then hand to the registered consumer along with the VERIFIED
   * publisher identity. Every decision is recorded in BrokerEvent (audit)
   * before it is applied.
   *
   * `publisher` comes from the OidcClient row whose brokerKey verified the
   * signature — that row, not the envelope, is the authority on the service
   * namespace. Consumers use `publisher.serviceNamespace`; they must never
   * derive a namespace from payload strings.
   */
  async ingest(
    envelope: BrokerEnvelope,
    brokerKeyOfPublisher: string,
    publisher: PublisherIdentity,
  ): Promise<void> {
    const reject = async (error: string) => {
      await this.record('inbound', envelope, false, error);
      this.logger.warn(`broker event rejected: ${error} (${envelope.event} from ${envelope.client})`);
    };

    if (!envelope.event || !envelope.client) return reject('malformed envelope');
    if (DENIED_SERVICE_EVENTS.includes(envelope.event)) {
      // Policy (not a malformed message): services describe their catalog,
      // the console decides who holds a claim. Loud on purpose — a client
      // pushing this is either stale SDK or trying to self-grant.
      this.logger.error(
        `BROKER POLICY VIOLATION: '${envelope.client}' attempted '${envelope.event}' — services may not grant claims`,
      );
      return reject(`'${envelope.event}' is denied — claims are granted in the admin console only`);
    }
    if (!SERVICE_PUBLISHED_EVENTS.includes(envelope.event)) {
      return reject(`services may not publish '${envelope.event}'`);
    }
    if (!isEnvelopeFresh(envelope)) return reject('stale event');
    if (!verifyEnvelopeSignature(envelope, brokerKeyOfPublisher)) return reject('bad signature');

    const consumer = this.consumers.get(envelope.event);
    if (!consumer) return reject('no consumer registered');

    try {
      await consumer(envelope, publisher);
      await this.record('inbound', envelope, true, undefined);
    } catch (err) {
      await this.record('inbound', envelope, false, (err as Error).message);
      this.logger.warn(`broker consumer failed for ${envelope.event}: ${(err as Error).message}`);
    }
  }

  /** Consumers registered by IAM modules at bootstrap (see broker.module.ts). */
  private readonly consumers = new Map<
    BrokerEventName,
    (env: BrokerEnvelope, publisher: PublisherIdentity) => Promise<void>
  >();

  registerConsumer(
    event: BrokerEventName,
    consumer: (env: BrokerEnvelope, publisher: PublisherIdentity) => Promise<void>,
  ): void {
    this.consumers.set(event, consumer);
  }

  subscribeOutbound(sub: (env: BrokerEnvelope) => Promise<void> | void): () => void {
    this.outboundSubscribers.add(sub);
    return () => this.outboundSubscribers.delete(sub);
  }

  /** Subscribe the driver's inbound channel → driver calls this on delivery. */
  bindDriver(): void {
    this.driver.subscribe(async (envelope) => {
      // The driver cannot know the publisher's key — the key service lookup
      // happens in the driver-agnostic ingest caller; see broker.module.ts
      // which wraps ingest with the key resolution.
      await this.ingestWithKeyLookup(envelope);
    });
  }

  private async ingestWithKeyLookup(envelope: BrokerEnvelope): Promise<void> {
    // Resolve the publisher by its registered clientId. This row is the ONLY
    // authority on the service namespace — the envelope carries no namespace
    // for a client to spoof.
    const client = envelope.client
      ? await this.prisma.oidcClient.findUnique({ where: { clientId: envelope.client } })
      : null;
    if (!client?.brokerKey) {
      await this.record('inbound', envelope, false, `unknown client or no broker key: ${envelope.client}`);
      this.logger.warn(`broker event from unknown client '${envelope.client}' dropped`);
      return;
    }
    await this.ingest(envelope, client.brokerKey, {
      clientId: client.clientId,
      clientName: client.clientName,
      serviceNamespace: client.serviceNamespace,
    });
  }

  private async record(
    direction: 'inbound' | 'outbound',
    envelope: BrokerEnvelope,
    consumed: boolean,
    error?: string,
  ): Promise<void> {
    await this.prisma.brokerEvent
      .create({
        data: {
          direction,
          event: envelope.event,
          // Audit column is named `service`; it records the publisher's
          // clientId (the identity whose brokerKey signed the message).
          service: envelope.client,
          consumed,
          error,
          payload: JSON.stringify({ emittedAt: envelope.emittedAt, payload: envelope.payload }),
        },
      })
      .catch((err) => this.logger.warn(`broker audit row failed: ${err}`));
  }
}

export { BrokerDriverToken };
