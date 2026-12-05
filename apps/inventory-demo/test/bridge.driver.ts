/**
 * Bridge driver: implements the SDK's BrokerDriver interface for the demo.
 *
 *   demo publishes (catalog sync)  → publish() → onDemoPublish
 *     (the harness injects it into the IdP's inbound consumer)
 *   IdP publishes (session revoked) → harness calls publish()
 *     directly → the demo's bound deliver() (deny-cache priming)
 *
 * One process, two apps, the same security path — HMAC signatures are
 * still verified by the receiving side's broker service.
 */
import type { BrokerDriver, BrokerEnvelope } from '@idp/iam-sdk';

export class BridgeDriver implements BrokerDriver {
  private deliver?: (envelope: BrokerEnvelope) => Promise<void>;

  /** Harness hook: what to do with events the DEMO publishes. */
  onDemoPublish?: (envelope: BrokerEnvelope) => Promise<void>;

  /**
   * publish() is called by the demo's IamBrokerService for outbound events
   * AND by the harness for IdP-emitted events. Distinguish by `client`:
   * null = IdP-emitted (already heading to deliver()); a clientId = ours.
   */
  async publish(envelope: BrokerEnvelope): Promise<void> {
    if (envelope.client !== null && this.onDemoPublish) {
      await this.onDemoPublish(envelope);
      return;
    }
    // IdP-emitted (client === null) → demo's inbound consumer.
    await this.deliver?.(envelope);
  }

  /** The demo's IamBrokerService binds its inbound handler here. */
  subscribe(deliver: (envelope: BrokerEnvelope) => Promise<void>): void {
    this.deliver = deliver;
  }
}
