import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import amqp, {
  type AmqpConnectionManager,
  type Channel,
  type ChannelWrapper,
} from 'amqp-connection-manager';
import type { ConsumeMessage } from 'amqplib';
import { BrokerEnvelope } from './broker.contracts.js';
import { BrokerDriver } from './broker.driver.js';

const EXCHANGE = 'idp';
const QUEUE = 'idp.iam';
/** Max wait for a publish to be confirmed by the broker; bounds a request
 *  when RabbitMQ is down (the wrapper would otherwise buffer indefinitely). */
const PUBLISH_TIMEOUT_MS = 5_000;

/**
 * Production driver: RabbitMQ topic exchange `idp` (docs/07). The broker is a
 * shared instance across services, so the exchange is IdP-owned (named `idp`)
 * to avoid colliding with other services' exchanges.
 *   outbound routing key: iam.<event-suffix>   e.g. iam.session.revoked
 *   inbound  queue: idp.iam, bound to iam.claims.# and iam.user.claims.granted
 *
 * `iam.claims.#` (not `iam.claims.*`): topic `*` matches exactly ONE word,
 * and the catalog event is `iam.claims.catalog.sync` — two words after
 * `claims`. The binding must cover the full event name.
 *
 * The grants routing key stays BOUND although the event is denied
 * (broker.contracts.ts DENIED_SERVICE_EVENTS): keeping it routed means a
 * stale client's grant attempt reaches BrokerService and lands as a rejected
 * BrokerEvent audit row, instead of silently vanishing unroutable.
 *
 * Transport is amqp-connection-manager over amqplib: it owns reconnect with
 * backoff, re-runs the channel `setup` on every reconnect (exchange/queue/
 * bindings restored automatically), buffers publishes while disconnected
 * (bounded here by publishTimeout), and re-establishes the consumer. This
 * driver makes NO security decisions — BrokerService verifies every envelope.
 */
@Injectable()
export class AmqpBrokerDriver implements BrokerDriver, OnModuleDestroy {
  private readonly logger = new Logger(AmqpBrokerDriver.name);
  private readonly connection: AmqpConnectionManager;
  private readonly channel: ChannelWrapper;
  private deliver?: (envelope: BrokerEnvelope) => Promise<void>;
  private lastConnectFailureLog = 0;

  constructor(private readonly url: string) {
    this.connection = amqp.connect(url, { reconnectTimeInSeconds: 5 });

    this.connection.on('connect', () => {
      this.logger.log(`connected to RabbitMQ (${this.redact(this.url)})`);
    });
    this.connection.on('disconnect', ({ err }) => {
      this.logger.warn(`broker connection lost — reconnecting (${err?.message ?? 'unknown'})`);
    });
    this.connection.on('connectFailed', ({ err }) => {
      // The manager retries every reconnectTimeInSeconds; keep the log
      // readable by reporting a down broker at most once per 30s.
      const now = Date.now();
      if (now - this.lastConnectFailureLog < 30_000) return;
      this.lastConnectFailureLog = now;
      this.logger.error(`broker connect failed (${this.redact(this.url)}): ${err.message}`);
    });

    this.channel = this.connection.createChannel({
      name: 'idp-broker',
      publishTimeout: PUBLISH_TIMEOUT_MS,
      // Runs on first connect AND after every reconnect, so the topology
      // and the consumer survive a broker restart without custom code.
      setup: async (ch: Channel) => {
        await ch.assertExchange(EXCHANGE, 'topic', { durable: true });
        const { queue } = await ch.assertQueue(QUEUE, { durable: true });
        await ch.bindQueue(queue, EXCHANGE, 'iam.claims.#');
        await ch.bindQueue(queue, EXCHANGE, 'iam.user.claims.granted');
      },
    });
    this.channel.on('error', (err) => {
      this.logger.error(`broker channel error: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  async publish(envelope: BrokerEnvelope): Promise<void> {
    try {
      await this.channel.publish(
        EXCHANGE,
        envelope.event, // routing key = full event name (topic match: iam.claims.#)
        Buffer.from(JSON.stringify(envelope)),
        { persistent: true, contentType: 'application/json' },
      );
    } catch (err) {
      this.logger.error(`publish failed (${envelope.event}): ${(err as Error).message}`);
    }
  }

  subscribe(deliver: (envelope: BrokerEnvelope) => Promise<void>): void {
    this.deliver = deliver;
    // Register the consumer on the wrapper (not the raw channel): it is
    // re-established automatically on reconnect and channel errors.
    void this.channel
      .consume(QUEUE, (msg) => void this.onMessage(msg))
      .catch((err) => this.logger.error(`broker consume failed: ${(err as Error).message}`));
  }

  private async onMessage(msg: ConsumeMessage): Promise<void> {
    if (!this.deliver) {
      // Consumer was registered before bindDriver; requeue for the bound one.
      this.channel.nack(msg, false, true);
      return;
    }
    try {
      const envelope = JSON.parse(msg.content.toString()) as BrokerEnvelope;
      await this.deliver(envelope);
      this.channel.ack(msg);
    } catch (err) {
      this.logger.warn(`bad broker message: ${(err as Error).message}`);
      this.channel.nack(msg, false, false); // dead-letter, never redeliver garbage
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel.close().catch(() => undefined);
    await this.connection.close().catch(() => undefined);
  }

  private redact(url: string): string {
    return url.replace(/:[^:@/]*@/, ':***@');
  }
}
