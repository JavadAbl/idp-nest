import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import amqplib, { type Channel, type ChannelModel } from 'amqplib';
import type { BrokerEnvelope } from '../envelope.js';
import type { BrokerDriver } from './driver.js';

/**
 * Production driver: RabbitMQ topic exchange `iam` — mirror of the IdP's
 * AmqpBrokerDriver. Outbound: routing key = event name. Inbound: this
 * service's queue `<namespace>.iam`, bound to iam.session.revoked and
 * iam.user.claims.updated (the IdP-emitted events services care about).
 *
 * The queue name uses this service's claims NAMESPACE (derived from its
 * resource indicator), not its client_id — the namespace is what the IdP
 * routes claims by, and it is stable across client_id renames.
 */
@Injectable()
export class AmqpBrokerDriver implements BrokerDriver, OnModuleDestroy {
  private readonly logger = new Logger(AmqpBrokerDriver.name);
  private channel?: Channel;
  private connection?: ChannelModel;
  private connecting?: Promise<void>;
  private deliver?: (envelope: BrokerEnvelope) => Promise<void>;

  constructor(
    private readonly url: string,
    private readonly namespace: string,
  ) {}

  private async ensure(): Promise<Channel> {
    if (this.channel) return this.channel;
    this.connecting ??= this.connect();
    await this.connecting;
    if (!this.channel) throw new Error('broker channel unavailable');
    return this.channel;
  }

  private async connect(): Promise<void> {
    this.connection = await amqplib.connect(this.url);
    this.channel = await this.connection.createChannel();
    await this.channel.assertExchange('iam', 'topic', { durable: true });
    const queue = `${this.namespace}.iam`;
    await this.channel.assertQueue(queue, { durable: true });
    await this.channel.bindQueue(queue, 'iam', 'iam.session.revoked');
    await this.channel.bindQueue(queue, 'iam', 'iam.user.claims.updated');
    await this.channel.consume(queue, async (msg) => {
      if (!msg || !this.deliver) return;
      try {
        const envelope = JSON.parse(msg.content.toString()) as BrokerEnvelope;
        await this.deliver(envelope);
        this.channel?.ack(msg);
      } catch (err) {
        this.logger.warn(`bad broker message: ${(err as Error).message}`);
        this.channel?.nack(msg, false, false);
      }
    });
    this.connection.on('error', (err: Error) => {
      this.logger.error(`broker connection error: ${err.message}`);
      this.channel = undefined;
      this.connecting = undefined;
    });
    this.logger.log(`connected to RabbitMQ (${this.url.replace(/:[^:@/]*@/, ':***@')})`);
  }

  async publish(envelope: BrokerEnvelope): Promise<void> {
    try {
      const channel = await this.ensure();
      channel.publish(
        'iam',
        envelope.event,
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
