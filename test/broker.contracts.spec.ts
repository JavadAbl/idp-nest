import { describe, expect, it } from 'vitest';
import {
  BrokerEnvelope,
  BROKER_MAX_AGE_MS,
  canonicalJson,
  claimsBelongToNamespace,
  isEnvelopeFresh,
  signEnvelope,
  verifyEnvelopeSignature,
} from '#common/infrastructure/broker/broker.contracts.js';

describe('broker envelope', () => {
  it('canonicalJson is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: true, c: null }] })).toBe(
      canonicalJson({ a: [2, { c: null, d: true }], b: 1 }),
    );
  });

  it('signs and verifies (round trip)', () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ key: 'inventory.products.delete', title: 'Delete product' }] },
    };
    envelope.signature = signEnvelope(envelope, 'service-secret');
    expect(verifyEnvelopeSignature(envelope, 'service-secret')).toBe(true);
    expect(verifyEnvelopeSignature(envelope, 'wrong-key')).toBe(false);
  });

  it('signature covers every field (tamper ⇒ invalid)', () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.user.claims.granted',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: { user: { sub: 'u1' }, claims: ['inventory.products.create'], grantedBy: 'jdoe' },
    };
    envelope.signature = signEnvelope(envelope, 'k');
    const tampered = { ...envelope, service: 'billing' }; // escalate: another namespace
    expect(verifyEnvelopeSignature(tampered, 'k')).toBe(false);
    const tampered2 = { ...envelope, payload: { ...envelope.payload, claims: ['billing.*'] } };
    expect(verifyEnvelopeSignature(tampered2, 'k')).toBe(false);
  });

  it('freshness window rejects stale envelopes', () => {
    const stale = new Date(Date.now() - BROKER_MAX_AGE_MS - 1000).toISOString();
    expect(isEnvelopeFresh({ event: 'iam.session.revoked', service: null, emittedAt: stale, payload: {} as never })).toBe(false);
    expect(isEnvelopeFresh({ event: 'iam.session.revoked', service: null, emittedAt: new Date().toISOString(), payload: {} as never })).toBe(true);
    expect(isEnvelopeFresh({ event: 'iam.session.revoked', service: null, emittedAt: 'not-a-date', payload: {} as never })).toBe(false);
  });

  it('namespace ownership: inventory cannot touch billing', () => {
    expect(claimsBelongToNamespace(['inventory', 'inventory.products.create'], 'inventory')).toBe(true);
    expect(claimsBelongToNamespace(['inventory.products', 'billing.invoices'], 'inventory')).toBe(false);
    expect(claimsBelongToNamespace(['inventory2.products'], 'inventory')).toBe(false); // dot boundary!
  });
});
