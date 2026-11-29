import { describe, expect, it, beforeEach } from 'vitest';
import RedisMock from 'ioredis-mock';
import { MemoryOidcAdapter } from '#common/libs/oidc/adapters/memory.adapter.js';
import { RedisOidcAdapter, type RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';
import type { Adapter } from 'oidc-provider';

/**
 * Contract tests for the Redis adapter — the SAME scenarios the memory
 * adapter is exercised with via the e2e suites (upsert/find/consume/
 * destroy, uid lookup, grant-family revocation). The point: swapping
 * REDIS_URL in prod changes the storage, not the semantics.
 *
 * ioredis-mock backs the tests (no redis-server in dev); it implements the
 * command subset we use (get/set EX/ttl/del/sadd/srem/smembers/keys) but
 * NOT zset reply transforms — hence the zset-free adapter design.
 */

function fresh(): { memory: Adapter; redis: Adapter } {
  return {
    memory: new MemoryOidcAdapter('Session'),
    redis: new RedisOidcAdapter('Session', new RedisMock() as unknown as RedisLike),
  };
}

describe('oidc adapter contract (memory ≡ redis)', () => {
  let adapters: { memory: Adapter; redis: Adapter };

  beforeEach(() => {
    adapters = fresh();
  });

  it.each(['memory', 'redis'] as const)('%s: upsert then find round-trips the payload', async (which) => {
    const a = adapters[which];
    await a.upsert('token-1', { jti: 'token-1', grantId: 'g1', uid: 'u1' }, 60);
    expect(await a.find('token-1')).toMatchObject({ jti: 'token-1', grantId: 'g1', uid: 'u1' });
  });

  it.each(['memory', 'redis'] as const)('%s: missing ids are undefined', async (which) => {
    const a = adapters[which];
    expect(await a.find('nope')).toBeUndefined();
    expect(await a.findByUid('nope')).toBeUndefined();
    expect(await a.findByUserCode('nope')).toBeUndefined();
  });

  it.each(['memory', 'redis'] as const)('%s: consume stamps consumed without losing other fields', async (which) => {
    const a = adapters[which];
    await a.upsert('code-1', { jti: 'code-1', grantId: 'g2', redirectUri: 'http://x' }, 60);
    await a.consume('code-1');
    expect(await a.find('code-1')).toMatchObject({ consumed: expect.any(Number), redirectUri: 'http://x' });
  });

  it.each(['memory', 'redis'] as const)('%s: destroy removes the entry', async (which) => {
    const a = adapters[which];
    await a.upsert('t', { jti: 't' }, 60);
    await a.destroy('t');
    expect(await a.find('t')).toBeUndefined();
  });

  it.each(['memory', 'redis'] as const)('%s: findByUid locates a session by its uid index', async (which) => {
    const a = adapters[which];
    // Sessions are upserted with id = jti and payload.uid (provider shape).
    await a.upsert('jti-abc', { jti: 'jti-abc', uid: 'session-uid-1', accountId: 'user-1' }, 3600);
    expect(await a.findByUid('session-uid-1')).toMatchObject({ accountId: 'user-1' });
  });

  it.each(['memory', 'redis'] as const)('%s: revokeByGrantId sweeps every model tied to the grant', async (which) => {
    const a = adapters[which];
    // Two token "models" (separate adapter names in real life share the
    // same index space in redis; memory sweeps every store) tied to g9.
    await a.upsert('at-1', { jti: 'at-1', grantId: 'g9' }, 60);
    await a.upsert('at-2', { jti: 'at-2', grantId: 'g9' }, 60);
    await a.upsert('other', { jti: 'other', grantId: 'g8' }, 60);

    await a.revokeByGrantId('g9');

    expect(await a.find('at-1')).toBeUndefined();
    expect(await a.find('at-2')).toBeUndefined();
    expect(await a.find('other')).toBeDefined(); // different grant survives
  });

  it('redis: expired index members are pruned on findByUid', async () => {
    const redis = new RedisMock() as unknown as RedisLike;
    const a = new RedisOidcAdapter('Session', redis);
    // A stale index member pointing at nothing (as after TTL expiry).
    await (redis as unknown as { sadd(k: string, ...m: string[]): Promise<unknown> }).sadd(
      'oidc:idx:uid:ghost-uid',
      'Session:dead',
    );
    expect(await a.findByUid('ghost-uid')).toBeUndefined();
    // The dead member got pruned.
    expect(
      await (redis as unknown as { smembers(k: string): Promise<string[]> }).smembers('oidc:idx:uid:ghost-uid'),
    ).toEqual([]);
  });
});
