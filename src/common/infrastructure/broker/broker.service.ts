import { Inject, Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import {
  BrokerEnvelope,
  BrokerEventName,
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
      service: null,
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
   * Ingest a service-published event: verify signature, freshness, event
   * allow-list, then hand to the registered consumer. Every decision is
   * recorded in BrokerEvent (audit) before it is applied.
   */
  async ingest(envelope: BrokerEnvelope, brokerKeyOfPublisher: string): Promise<void> {
    const reject = async (error: string) => {
      await this.record('inbound', envelope, false, error);
      this.logger.warn(`broker event rejected: ${error} (${envelope.event} from ${envelope.service})`);
    };

    if (!envelope.event || !envelope.service) return reject('malformed envelope');
    if (!SERVICE_PUBLISHED_EVENTS.includes(envelope.event)) {
      return reject(`services may not publish '${envelope.event}'`);
    }
    if (!isEnvelopeFresh(envelope)) return reject('stale event');
    if (!verifyEnvelopeSignature(envelope, brokerKeyOfPublisher)) return reject('bad signature');

    const consumer = this.consumers.get(envelope.event);
    if (!consumer) return reject('no consumer registered');

    try {
      await consumer(envelope);
      await this.record('inbound', envelope, true, undefined);
    } catch (err) {
      await this.record('inbound', envelope, false, (err as Error).message);
      this.logger.warn(`broker consumer failed for ${envelope.event}: ${(err as Error).message}`);
    }
  }

  /** Consumers registered by IAM modules at bootstrap (see broker.module.ts). */
  private readonly consumers = new Map<BrokerEventName, (env: BrokerEnvelope) => Promise<void>>();

  registerConsumer(event: BrokerEventName, consumer: (env: BrokerEnvelope) => Promise<void>): void {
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
    const client = envelope.service
      ? await this.prisma.oidcClient.findUnique({ where: { serviceNamespace: envelope.service } })
      : null;
    if (!client?.brokerKey) {
      await this.record('inbound', envelope, false, `unknown service or no broker key: ${envelope.service}`);
      this.logger.warn(`broker event from unknown service '${envelope.service}' dropped`);
      return;
    }
    await this.ingest(envelope, client.brokerKey);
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
          service: envelope.service,
          consumed,
          error,
          payload: JSON.stringify({ emittedAt: envelope.emittedAt, payload: envelope.payload }),
        },
      })
      .catch((err) => this.logger.warn(`broker audit row failed: ${err}`));
  }
}

export { BrokerDriverToken };
