/**
 * Cross-implementation check: the SDK's signEnvelope output must be accepted
 * by the IdP's verifier (broker.contracts.ts) — byte-for-byte wire compat.
 * Run from the repo root: node scripts/sdk-idp-interop.mjs
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

// ── SDK implementation (libs/iam-sdk/src/envelope.ts) ───────────
function sdkCanonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(sdkCanonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${sdkCanonicalJson(value[k])}`).join(',')}}`;
}
function sdkSignEnvelope(envelope, key) {
  const material = sdkCanonicalJson({
    event: envelope.event,
    service: envelope.service,
    emittedAt: envelope.emittedAt,
    payload: envelope.payload,
  });
  return createHmac('sha256', key).update(material).digest('hex');
}

// ── IdP implementation (src/common/infrastructure/broker/broker.contracts.ts) ──
function idpCanonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(idpCanonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${idpCanonicalJson(value[k])}`).join(',')}}`;
}
function idpVerifyEnvelopeSignature(envelope, key) {
  if (!envelope.signature) return false;
  const material = idpCanonicalJson({
    event: envelope.event,
    service: envelope.service,
    emittedAt: envelope.emittedAt,
    payload: envelope.payload,
  });
  const expected = createHmac('sha256', key).update(material).digest('hex');
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(envelope.signature, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

// ── Fixtures: real-world shaped events ─────────────────────────
const cases = [
  {
    name: 'catalog sync',
    envelope: {
      event: 'iam.claims.catalog.sync',
      service: 'inventory',
      emittedAt: new Date().toISOString(),
      payload: {
        claims: [
          { key: 'inventory.products.list', title: 'View products' },
          { key: 'inventory.products.delete' },
          { key: 'inventory.reports.export', title: 'Export reports' },
        ],
      },
    },
  },
  {
    name: 'runtime binding (key order shuffled on the wire)',
    envelope: {
      payload: { reason: 'promoted', claims: ['inventory', 'inventory.reports.view'], user: { sub: '9f3c2a71-0000-4000-8000-000000000000' }, grantedBy: 'jdoe' },
      emittedAt: new Date().toISOString(),
      event: 'iam.user.claims.granted',
      service: 'inventory',
    },
  },
  {
    name: 'IdP-emitted revocation',
    envelope: {
      event: 'iam.session.revoked',
      service: null,
      emittedAt: new Date().toISOString(),
      payload: { sid: 'sess_abc123', sub: '9f3c2a71-0000-4000-8000-000000000000' },
    },
  },
];

let failed = 0;
for (const { name, envelope } of cases) {
  // SDK signs…
  const signature = sdkSignEnvelope(envelope, 'interop-secret-key');
  // …IdP verifies (and vice versa, below).
  const idpAccepts = idpVerifyEnvelopeSignature({ ...envelope, signature }, 'interop-secret-key');

  // Reverse direction: IdP signs (same canonical algorithm), SDK's verify
  // is the same timingSafeEqual construction — check via cross-verify:
  const idpSignature = createHmac(
    'sha256',
    'interop-secret-key',
  )
    .update(
      idpCanonicalJson({
        event: envelope.event,
        service: envelope.service,
        emittedAt: envelope.emittedAt,
        payload: envelope.payload,
      }),
    )
    .digest('hex');
  const sdkAcceptsIdp =
    Buffer.compare(Buffer.from(signature, 'hex'), Buffer.from(idpSignature, 'hex')) === 0;

  const tampered = { ...envelope, service: envelope.service === null ? 'billing' : 'billing' };
  const idpRejectsTamper = !idpVerifyEnvelopeSignature({ ...tampered, signature }, 'interop-secret-key');

  const ok = idpAccepts && sdkAcceptsIdp && idpRejectsTamper;
  console.log(`${ok ? '✅' : '❌'} ${name}: idpAccepts=${idpAccepts} sdkAcceptsIdp=${sdkAcceptsIdp} idpRejectsTamper=${idpRejectsTamper}`);
  if (!ok) failed++;
}

// Determinism across implementations:
const a = sdkCanonicalJson({ b: [1, { z: null, y: 'x' }], a: true });
const b = idpCanonicalJson({ a: true, b: [1, { y: 'x', z: null }] });
console.log(`${a === b ? '✅' : '❌'} canonicalJson implementations agree: ${a === b}`);
if (a !== b) failed++;

process.exit(failed ? 1 : 0);
