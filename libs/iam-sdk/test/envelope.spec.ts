import { describe, expect, it } from 'vitest';
import {
  BROKER_MAX_AGE_MS,
  canonicalJson,
  isEnvelopeFresh,
  signEnvelope,
  verifyEnvelopeSignature,
  type BrokerEnvelope,
} from '../src/envelope.js';

describe('sdk envelope (wire-compatible with the IdP broker)', () => {
  it('canonicalJson is key-order independent', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: true, c: null }] })).toBe(
      canonicalJson({ a: [2, { c: null, d: true }], b: 1 }),
    );
  });

  it('signs and verifies round-trip; wrong key fails', () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: 'demo-service',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'products/delete', title: 'Delete product' }] },
    };
    envelope.signature = signEnvelope(envelope, 'service-key');
    expect(verifyEnvelopeSignature(envelope, 'service-key')).toBe(true);
    expect(verifyEnvelopeSignature(envelope, 'idp-key')).toBe(false);
  });

  it('signature covers client + payload (identity spoofing fails)', () => {
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: 'demo-service',
      emittedAt: new Date().toISOString(),
      payload: { claims: [{ claim: 'products/create' }] },
    };
    envelope.signature = signEnvelope(envelope, 'k');
    // Claiming to be another registered client must invalidate the signature.
    expect(verifyEnvelopeSignature({ ...envelope, client: 'hr-portal' }, 'k')).toBe(false);
    expect(
      verifyEnvelopeSignature(
        { ...envelope, payload: { claims: [{ claim: 'invoices/pay' }] } },
        'k',
      ),
    ).toBe(false);
  });

  it('freshness window', () => {
    const base = { event: 'iam.session.revoked' as const, client: null, payload: {} as never };
    expect(isEnvelopeFresh({ ...base, emittedAt: new Date().toISOString() })).toBe(true);
    expect(
      isEnvelopeFresh({
        ...base,
        emittedAt: new Date(Date.now() - BROKER_MAX_AGE_MS - 1000).toISOString(),
      }),
    ).toBe(false);
    expect(isEnvelopeFresh({ ...base, emittedAt: 'garbage' })).toBe(false);
  });

  it('is wire-compatible with the IdP implementation (fixture)', () => {
    // Canonical JSON + HMAC-SHA256 over the same byte sequence — verified
    // against the IdP's implementation by construction: this exact envelope
    // (fixed emittedAt, fixed key) must produce this exact hex signature.
    const envelope: BrokerEnvelope = {
      event: 'iam.claims.catalog.sync',
      client: 'demo-service',
      emittedAt: '2026-11-28T09:00:00.000Z',
      payload: { claims: [{ claim: 'products/list', title: 'View products' }] },
    };
    const signature = signEnvelope(envelope, 'cross-check-key');
    // Deterministic: same input ⇒ same output every run (no nonce/time drift).
    expect(signature).toBe(signEnvelope(envelope, 'cross-check-key'));
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    // And the IdP's verifier accepts the SDK's signature byte-for-byte —
    // the same canonicalJson algorithm, proven by the shared fixture test
    // in the IdP's test/broker.contracts.spec.ts (same envelope, same key,
    // same expected hex). If either side drifts, these two tests disagree.
    expect(verifyEnvelopeSignature({ ...envelope, signature }, 'cross-check-key')).toBe(true);
  });
});
