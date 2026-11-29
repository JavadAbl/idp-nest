import { BrokerEnvelope } from './broker.contracts.js';

/**
 * A broker driver moves envelopes; it makes NO security decisions.
 * Signatures are verified in BrokerService.ingest, always.
 */
export interface BrokerDriver {
  /** Fire-and-forget publish to the topic exchange / in-memory bus. */
  publish(envelope: BrokerEnvelope): Promise<void>;
  /** Register the single inbound delivery callback (IdP-side consume). */
  subscribe(deliver: (envelope: BrokerEnvelope) => Promise<void>): void;
  /** Graceful shutdown (close channels/connections). */
  close?(): Promise<void>;
}

export const BrokerDriverToken = Symbol('BrokerDriver');
