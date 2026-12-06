import { describe, expect, it, beforeEach } from 'vitest';
import RedisMock from 'ioredis-mock';
import { MemoryOidcAdapter } from '#common/libs/oidc/adapters/memory.adapter.js';
import { RedisOidcAdapter, type RedisLike } from '#common/libs/oidc/adapters/redis.adapter.js';
import type { Adapter } from 'oidc-provider';

/**
 * Contract tests for the Redis adapter — the SAME scenarios the memory
 * adapter is exercised with (upsert/find/consume/destroy, uid lookup,
 * grant-family revocation). The point: swapping the store changes nothing
 * but durability and sharing.
 *
 * Redis-specific tests below cover what the memory double cannot express:
 * a consumption marker written by one replica being visible to another.
 *
 * ioredis-mock backs the tests (no redis-server in dev); it implements the
 * command subset we use (get/set EX/PX/NX/pttl/pexpire/del/sadd/srem/
 * smembers/zadd/zremrangebyscore/zcard/eval).
 */

/**
 * ioredis-mock keys its store by host:port/db, so every instance shares one
 * global database by default (including across test cases). Handing each
 * case its own db number gives real isolation, and two clients on the SAME
 * db is exactly what "two replicas, one Redis" means.
 */
let nextDb = 1;
const freshRedis = (): RedisLike => new RedisMock({ db: nextDb++ }) as unknown as RedisLike;
const sharedRedis = (): { a: RedisLike; b: RedisLike } => {
  const db = nextDb++;
  return {
    a: new RedisMock({ db }) as unknown as RedisLike,
    b: new RedisMock({ db }) as unknown as RedisLike,
  };
};

function fresh(): { memory: Adapter; redis: Adapter } {
  return {
    memory: new MemoryOidcAdapter('Session'),
    redis: new RedisOidcAdapter('Session', freshRedis()),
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
});

describe('redis adapter: cross-replica semantics', () => {
  /** Two adapter instances over ONE shared store = two IdP replicas. */
  function replicas(): { a: RedisOidcAdapter; b: RedisOidcAdapter; redis: RedisLike } {
    const { a, b } = sharedRedis();
    return {
      a: new RedisOidcAdapter('AuthorizationCode', a),
      b: new RedisOidcAdapter('AuthorizationCode', b),
      redis: a,
    };
  }

  it('a code consumed on replica A reads as consumed on replica B', async () => {
    const { a, b } = replicas();
    await a.upsert('code-x', { jti: 'code-x', grantId: 'g1' }, 60);

    await a.consume('code-x');

    expect(await b.find('code-x')).toMatchObject({ consumed: expect.any(Number) });
  });

  it('consume is idempotent and never resurrects an unconsumed payload', async () => {
    const { a, b } = replicas();
    await a.upsert('code-y', { jti: 'code-y' }, 60);

    await a.consume('code-y');
    const first = (await a.find('code-y'))?.consumed;
    await b.consume('code-y'); // already consumed — must not clear the mark
    const second = (await b.find('code-y'))?.consumed;

    expect(first).toEqual(expect.any(Number));
    expect(second).toBe(first);
  });

  it('destroy removes the consumption marker too', async () => {
    const { a, redis } = replicas();
    await a.upsert('code-z', { jti: 'code-z' }, 60);
    await a.consume('code-z');
    expect(await redis.get('oidc:consumed:AuthorizationCode:code-z')).not.toBeNull();

    await a.destroy('code-z');

    expect(await redis.get('oidc:consumed:AuthorizationCode:code-z')).toBeNull();
  });

  it('revokeByGrantId drops the uid index member of the swept model', async () => {
    const { a, redis } = replicas();
    // A session-shaped payload carries both grantId and uid.
    await a.upsert('sess-1', { jti: 'sess-1', grantId: 'g7', uid: 'uid-7' }, 60);
    expect(await redis.smembers('oidc:idx:uid:uid-7')).toContain('AuthorizationCode:sess-1');

    await a.revokeByGrantId('g7');

    expect(await redis.smembers('oidc:idx:uid:uid-7')).toEqual([]);
  });

  it('models without expiresIn still store (no invented command)', async () => {
    const { a, redis } = replicas();
    // Used to call a non-existent setWithoutTtl → runtime error.
    await a.upsert('no-ttl', { jti: 'no-ttl' });
    expect(await a.find('no-ttl')).toMatchObject({ jti: 'no-ttl' });
    expect(await redis.pttl('oidc:AuthorizationCode:no-ttl')).toBe(-1);
  });

  it('expired index members are pruned on findByUid', async () => {
    const redis = freshRedis();
    const a = new RedisOidcAdapter('Session', redis);
    // A stale index member pointing at nothing (as after TTL expiry).
    await redis.sadd('oidc:idx:uid:ghost-uid', 'Session:dead');
    expect(await a.findByUid('ghost-uid')).toBeUndefined();
    // The dead member got pruned.
    expect(await redis.smembers('oidc:idx:uid:ghost-uid')).toEqual([]);
  });
});
