import { describe, expect, it } from 'vitest';
import RedisMock from 'ioredis-mock';
import { SharedDenyListClient } from '../src/shared-deny-list.client.js';
import type { SharedDenyListRedis } from '../src/shared-deny-list.client.js';

/**
 * Shared deny-list contract (docs/05 hard-guarantee layer). The KEY LAYOUT
 * is the contract: whatever the IdP's SharedDenyListService writes, this
 * client must find — both sides of the wire in one suite, so a rename on
 * either end fails here first.
 */
const SID = 'sess-abc-123';

function idpWrite(redis: SharedDenyListRedis, sid: string, ttlSeconds = 100): Promise<unknown> {
  // Exactly what the IdP's SharedDenyListService.addSid does.
  return (redis as unknown as {
    set(k: string, v: string, mode: 'EX', ttl: number): Promise<unknown>;
  }).set(`iam:denylist:sid:${sid}`, '1', 'EX', ttlSeconds);
}

describe('SharedDenyListClient (service side)', () => {
  it('finds a sid the IdP wrote — same key layout both ends', async () => {
    const redis = new RedisMock() as unknown as SharedDenyListRedis;
    const client = new SharedDenyListClient({ redis });
    expect(await client.isSidDenied(SID)).toBe(false);
    await idpWrite(redis, SID);
    expect(await client.isSidDenied(SID)).toBe(true);
  });

  it('is a no-op when unconfigured (the opt-out default)', async () => {
    const client = new SharedDenyListClient(undefined);
    expect(client.isConfigured()).toBe(false);
    await expect(client.isSidDenied(SID)).resolves.toBe(false);
  });

  it('fails OPEN when Redis errors — local deny-cache still guards the route', async () => {
    const broken: SharedDenyListRedis = {
      get: () => Promise.reject(new Error('connection lost')),
    };
    const client = new SharedDenyListClient({ redis: broken });
    await expect(client.isSidDenied(SID)).resolves.toBe(false);
  });

  it('undefined sid is never denied (tokens without sid, e.g. client-credentials)', async () => {
    const redis = new RedisMock() as unknown as SharedDenyListRedis;
    const client = new SharedDenyListClient({ redis });
    await idpWrite(redis, 'other-sid');
    await expect(client.isSidDenied(undefined)).resolves.toBe(false);
  });
});
