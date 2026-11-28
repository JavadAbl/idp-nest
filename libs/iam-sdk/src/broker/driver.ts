import type { BrokerEnvelope } from '../envelope.js';

/**
 * A broker driver moves envelopes; it makes NO security decisions.
 * (Mirror of the IdP's driver contract — services and IdP share the wire
 * format but implement their own drivers.)
 */
export interface BrokerDriver {
  publish(envelope: BrokerEnvelope): Promise<void>;
  subscribe(deliver: (envelope: BrokerEnvelope) => Promise<void>): void;
  close?(): Promise<void>;
}

export const BrokerDriverToken = Symbol('IamBrokerDriver');
