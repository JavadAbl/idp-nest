import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import { BrokerEnvelope } from './broker.contracts.js';
import { BrokerDriver } from './broker.driver.js';

/**
 * Production driver: RabbitMQ topic exchange `iam` (docs/07).
 *   outbound routing key: iam.<event-suffix>   e.g. iam.session.revoked
 *   inbound  queue: idp.iam, bound to iam.claims.* and iam.user.claims.granted
 *
 * The grants routing key stays BOUND although the event is denied
 * (broker.contracts.ts DENIED_SERVICE_EVENTS): keeping it routed means a
 * stale client's grant attempt reaches BrokerService and lands as a rejected
 * BrokerEvent audit row, instead of silently vanishing unroutable.
 *
 * Connection recovery is amqplib's reconnect-with-backoff via URL; on
 * publish failure we log and drop — consumers are idempotent and the next
 * event re-syncs state (catalog sync re-runs at every service boot).
 *
 * amqplib ≥2: connect() resolves a ChannelModel (the old `Connection`
 * type is now the low-level socket wrapper) — createChannel/close live on
 * the ChannelModel.
 */
@Injectable()
export class AmqpBrokerDriver implements BrokerDriver, OnModuleDestroy {
  private readonly logger = new Logger(AmqpBrokerDriver.name);
  private channel?: Channel;
  private connection?: ChannelModel;
  private connecting?: Promise<void>;
  private deliver?: (envelope: BrokerEnvelope) => Promise<void>;

  constructor(private readonly url: string) {}

  private async ensure(): Promise<Channel> {
    if (this.channel) return this.channel;
    this.connecting ??= this.connect();
    await this.connecting;
    if (!this.channel) throw new Error('broker channel unavailable');
    return this.channel;
  }

  private async connect(): Promise<void> {
    const connection = await amqplib.connect(this.url);
    const channel = await connection.createChannel();
    await channel.assertExchange('iam', 'topic', { durable: true });
    const { queue } = await channel.assertQueue('idp.iam', { durable: true });
    await channel.bindQueue(queue, 'iam', 'iam.claims.*');
    await channel.bindQueue(queue, 'iam', 'iam.user.claims.granted');
    channel.consume(queue, async (msg) => {
      if (!msg || !this.deliver) return;
      try {
        const envelope = JSON.parse(msg.content.toString()) as BrokerEnvelope;
        await this.deliver(envelope);
        channel.ack(msg);
      } catch (err) {
        this.logger.warn(`bad broker message: ${(err as Error).message}`);
        channel.nack(msg, false, false); // dead-letter, never redeliver garbage
      }
    });
    connection.on('error', (err: Error) => {
      this.logger.error(`broker connection error: ${err.message}`);
      this.channel = undefined;
      this.connecting = undefined;
    });
    this.connection = connection;
    this.channel = channel;
    this.logger.log(`connected to RabbitMQ (${this.url.replace(/:[^:@/]*@/, ':***@')})`);
  }

  async publish(envelope: BrokerEnvelope): Promise<void> {
    try {
      const channel = await this.ensure();
      channel.publish(
        'iam',
        envelope.event, // routing key = full event name (topic match: iam.claims.*)
        Buffer.from(JSON.stringify(envelope)),
        { persistent: true, contentType: 'application/json' },
      );
    } catch (err) {
      this.logger.error(`publish failed (${envelope.event}): ${(err as Error).message}`);
    }
  }

  subscribe(deliver: (envelope: BrokerEnvelope) => Promise<void>): void {
    this.deliver = deliver;
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }
}
