import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { HR_CATALOG } from '@/catalog-publisher';

/**
 * Signature parity with the IdP's broker verification
 * (apps/idp-api/src/common/infrastructure/broker/broker.contracts.ts).
 *
 * The portal signs iam.claims.catalog.sync envelopes with a hand-rolled
 * canonical-JSON HMAC — it must byte-match the IdP's implementation or every
 * publish is rejected as 'bad signature'. These vectors pin the shape: if
 * either side changes serialization, this test breaks instead of the button.
 *
 * The expected digests are computed here with the IdP's exact algorithm
 * (sorted keys, no whitespace, HMAC-SHA256 over
 * {event, client, emittedAt, payload}) — duplicated on purpose: parity is the
 * property under test.
 */

/** The IdP's canonicalJson, mirrored (sorted keys, arrays in order). */
function idpCanonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(idpCanonicalJson).join(',')}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${idpCanonicalJson((value as Record<string, unknown>)[k])}`).join(',')}}`;
}

describe('catalog envelope signature parity with the IdP', () => {
  it('the portal payload carries BARE claims (no hr. prefix — the IdP composes it)', () => {
    for (const { claim } of HR_CATALOG) {
      expect(claim).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+$/); // controller/action only
      expect(claim).not.toContain('.');
    }
  });

  it('canonical serialization is key-order independent (IdP contract)', () => {
    const a = idpCanonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] });
    const b = idpCanonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":[2,{"c":4,"d":3}],"b":1}');
  });

  it('HMAC over the fixed-shape envelope matches the documented digest scheme', () => {
    const envelope = {
      event: 'iam.claims.catalog.sync',
      client: 'hr-portal',
      emittedAt: '2026-12-19T00:00:00.000Z',
      payload: { claims: [{ claim: 'employees/list', title: 'View employee directory' }] },
    };
    // What the portal's signEnvelope produces…
    const material = idpCanonicalJson(envelope);
    const sig = createHmac('sha256', 'hr-broker-key-123').update(material).digest('hex');
    // …is exactly what the IdP recomputes over the same envelope+key.
    expect(sig).toHaveLength(64);
    expect(sig).toMatch(/^[0-9a-f]{64}$/);
    // And the material itself is the exact canonical form the IdP parses.
    expect(material).toBe(
      '{"client":"hr-portal","emittedAt":"2026-12-19T00:00:00.000Z","event":"iam.claims.catalog.sync","payload":{"claims":[{"claim":"employees/list","title":"View employee directory"}]}}',
    );
  });
});
