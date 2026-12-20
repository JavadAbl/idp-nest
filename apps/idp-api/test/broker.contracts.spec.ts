import { describe, expect, it } from 'vitest';
import {
  BrokerEnvelope,
  BROKER_MAX_AGE_MS,
  DENIED_SERVICE_EVENTS,
  SERVICE_PUBLISHED_EVENTS,
  canonicalJson,
  isEnvelopeFresh,
  signEnvelope,
  verifyEnvelopeSignature,
} from '#common/infrastructure/broker/broker.contracts.js';
import { isValidBareClaim, qualifyClaim } from '#common/utils/claims.js';

describe('broker envelope', () => {
  it('canonicalJson is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: true, c: null }] })).toBe(
      canonicalJson({ a: [2, { c: null, d: true }], b: 1 }),
    );
  });

  it('signs and verifies (round trip)', () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: 'example-service',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'products/delete', title: 'Delete product' }] },
    };
    envelope.signature = signEnvelope(envelope, 'service-secret');
    expect(verifyEnvelopeSignature(envelope, 'service-secret')).toBe(true);
    expect(verifyEnvelopeSignature(envelope, 'wrong-key')).toBe(false);
  });

  it('signature covers every field (tamper ⇒ invalid)', () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: 'example-service',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'products/create', title: 'Create product' }] },
    };
    envelope.signature = signEnvelope(envelope, 'k');
    const tampered = { ...envelope, client: 'another-client' }; // spoof: another client
    expect(verifyEnvelopeSignature(tampered, 'k')).toBe(false);
    const tampered2 = {
      ...envelope,
      payload: { claims: [{ claim: 'invoices/pay' }] },
    };
    expect(verifyEnvelopeSignature(tampered2, 'k')).toBe(false);
  });

  it('services may publish the catalog but never grant claims', () => {
    expect(SERVICE_PUBLISHED_EVENTS).toContain('iam.claims.catalog.sync');
    expect(SERVICE_PUBLISHED_EVENTS).not.toContain('iam.user.claims.granted');
    // Kept in the union + denied (not deleted) so a stale client's attempt
    // still lands as a rejected audit row.
    expect(DENIED_SERVICE_EVENTS).toContain('iam.user.claims.granted');
  });

  it('freshness window rejects stale envelopes', () => {
    const stale = new Date(Date.now() - BROKER_MAX_AGE_MS - 1000).toISOString();
    expect(isEnvelopeFresh({ event: 'iam.session.revoked', client: null, emittedAt: stale, payload: {} as never })).toBe(false);
    expect(isEnvelopeFresh({ event: 'iam.session.revoked', client: null, emittedAt: new Date().toISOString(), payload: {} as never })).toBe(true);
    expect(isEnvelopeFresh({ event: 'iam.session.revoked', client: null, emittedAt: 'not-a-date', payload: {} as never })).toBe(false);
  });
});

describe('namespace ownership is now the IdP\'s job, not the client\'s', () => {
  it('accepts controller/action and rejects anything that names a namespace', () => {
    expect(isValidBareClaim('products/delete')).toBe(true);
    // The old wire format (and any attempt to pick a namespace) is refused.
    expect(isValidBareClaim('inventory.products.delete')).toBe(false);
    expect(isValidBareClaim('billing/invoices/pay')).toBe(false);
  });

  it('the prefix always comes from the verified publisher, never the payload', () => {
    // Same bare claim, two different publishers → two different keys. A
    // client cannot reach another namespace because it never supplies one.
    expect(qualifyClaim('inventory', 'products/delete')).toBe('inventory.products.delete');
    expect(qualifyClaim('billing', 'products/delete')).toBe('billing.products.delete');
    expect(qualifyClaim('inventory2', 'products/delete')).toBe('inventory2.products.delete');
  });
});
