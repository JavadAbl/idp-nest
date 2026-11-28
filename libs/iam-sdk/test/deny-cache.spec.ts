import { describe, expect, it } from 'vitest';
import { DenyCacheService } from '../src/deny-cache.service.js';
import { MemoryBrokerDriver } from '../src/broker/memory.driver.js';
import { IamBrokerService } from '../src/broker/broker.service.js';
import { signEnvelope, type BrokerEnvelope } from '../src/envelope.js';

const SERVICE_KEY = 'inventory-service-key';
const IDP_KEY = 'idp-public-broker-key';

function makeBroker() {
  const driver = new MemoryBrokerDriver();
  const denyCache = new DenyCacheService();
  const broker = new IamBrokerService(driver, denyCache, {
    service: 'inventory',
    serviceKey: SERVICE_KEY,
    idpKey: IDP_KEY,
  });
  broker.onModuleInit();
  return { driver, denyCache, broker };
}

describe('deny-cache + broker subscription', () => {
  it('iam.session.revoked (verified, fresh) primes the deny-cache', async () => {
    const { driver, denyCache } = makeBroker();
    const envelope: BrokerEnvelope = {
      event: 'iam.session.revoked',
      service: null,
      emittedAt: new Date().toISOString(),
      payload: { sid: 'sess-abc', sub: 'user-1' },
    };
    envelope.signature = signEnvelope(envelope, IDP_KEY);
    await driver.inject(envelope);

    expect(denyCache.isRevoked('sess-abc')).toBe(true);
    expect(denyCache.isRevoked('sess-other')).toBe(false);
    expect(denyCache.isRevoked(undefined)).toBe(false);
  });

  it('bad signature on iam.session.revoked is dropped', async () => {
    const { driver, denyCache } = makeBroker();
    await driver.inject({
      event: 'iam.session.revoked',
      service: null,
      emittedAt: new Date().toISOString(),
      payload: { sid: 'sess-bad', sub: 'user-1' },
      signature: 'deadbeef'.repeat(8),
    });
    expect(denyCache.isRevoked('sess-bad')).toBe(false);
  });

  it('stale iam.session.revoked is dropped', async () => {
    const { driver, denyCache } = makeBroker();
    const envelope: BrokerEnvelope = {
      event: 'iam.session.revoked',
      service: null,
      emittedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      payload: { sid: 'sess-old', sub: 'user-1' },
    };
    envelope.signature = signEnvelope(envelope, IDP_KEY);
    await driver.inject(envelope);
    expect(denyCache.isRevoked('sess-old')).toBe(false);
  });

  it('service-published events on the inbound channel are dropped (unexpected)', async () => {
    const { driver, denyCache } = makeBroker();
    const envelope: BrokerEnvelope = {
      event: 'iam.user.claims.granted',
      service: 'billing', // even properly signed by another service
      emittedAt: new Date().toISOString(),
      payload: { user: { sub: 'u' }, claims: ['billing.invoices.pay'], grantedBy: 'x' },
    };
    envelope.signature = signEnvelope(envelope, SERVICE_KEY);
    await driver.inject(envelope);
    expect(denyCache.isRevoked('anything')).toBe(false); // nothing applied
  });

  it('iam.user.claims.updated bumps the claims version', async () => {
    const { driver, denyCache } = makeBroker();
    const v0 = denyCache.claimsVersion('user-1');
    const envelope: BrokerEnvelope = {
      event: 'iam.user.claims.updated',
      service: null,
      emittedAt: new Date().toISOString(),
      payload: { sub: 'user-1' },
    };
    envelope.signature = signEnvelope(envelope, IDP_KEY);
    await driver.inject(envelope);
    expect(denyCache.claimsVersion('user-1')).toBeGreaterThan(v0);
  });
});
