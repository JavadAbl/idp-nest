import { Injectable, Logger } from '@nestjs/common';
import type { BrokerEnvelope } from '../envelope.js';
import type { BrokerDriver } from './driver.js';

/**
 * Dev/test driver: in-process delivery. Tests use inject() to simulate the
 * IdP emitting events; the IdP's own e2e suite does the same trick. NOT
 * for production — messages never leave the process.
 */
@Injectable()
export class MemoryBrokerDriver implements BrokerDriver {
  private readonly logger = new Logger(MemoryBrokerDriver.name);
  private deliver?: (envelope: BrokerEnvelope) => Promise<void>;

  async publish(envelope: BrokerEnvelope): Promise<void> {
    // Outbound service events have no in-process consumer; nothing to do.
    void envelope;
  }

  subscribe(deliver: (envelope: BrokerEnvelope) => Promise<void>): void {
    this.deliver = deliver;
  }

  /** Test seam: simulate an incoming (IdP-emitted) envelope. */
  async inject(envelope: BrokerEnvelope): Promise<void> {
    if (!this.deliver) throw new Error('no subscriber bound yet');
    await this.deliver(envelope);
  }
}
