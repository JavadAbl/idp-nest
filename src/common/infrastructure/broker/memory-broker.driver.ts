import { Injectable, Logger } from '@nestjs/common';
import { BrokerEnvelope } from './broker.contracts.js';
import { BrokerDriver } from './broker.driver.js';

/**
 * Dev/test driver: same-process delivery. The E2E suite drives this to
 * assert the full consumer pipeline (signature → freshness → apply) without
 * RabbitMQ. NOT for production — messages never leave the process.
 */
@Injectable()
export class MemoryBrokerDriver implements BrokerDriver {
  private readonly logger = new Logger(MemoryBrokerDriver.name);
  private deliver?: (envelope: BrokerEnvelope) => Promise<void>;
  private readonly seen: BrokerEnvelope[] = [];

  async publish(envelope: BrokerEnvelope): Promise<void> {
    this.seen.push(envelope);
    if (this.deliver && envelope.service !== null) {
      // Only service-published events flow inbound; IdP-emitted events
      // (service === null) are outbound by definition.
      await this.deliver(envelope).catch((err) => this.logger.warn(`delivery failed: ${err}`));
    }
  }

  subscribe(deliver: (envelope: BrokerEnvelope) => Promise<void>): void {
    this.deliver = deliver;
  }

  /** Test seam: simulate an external service publishing a signed envelope. */
  async inject(envelope: BrokerEnvelope): Promise<void> {
    if (!this.deliver) throw new Error('no subscriber bound yet');
    await this.deliver(envelope);
  }

  /** Test seam: what this "broker" has seen published by the IdP. */
  published(): readonly BrokerEnvelope[] {
    return this.seen;
  }
}
