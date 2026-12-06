import type { Adapter } from 'oidc-provider';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';

/**
 * The oidc-provider adapter (docs/05: Redis holds ALL ephemeral protocol
 * state — codes, sessions, grants, tokens, interactions; Postgres/SQLite
 * holds the durable registry). This is the only runtime adapter: the IdP
 * runs as several replicas and a code minted on one must be exchangeable on
 * another, so any process-local store would be wrong by construction.
 *
 * Layout (no sorted sets — keeps the command surface basic and testable):
 *   oidc:<name>:<id>            → JSON payload, TTL = model TTL
 *   oidc:consumed:<name>:<id>   → consumption stamp (epoch seconds), TTL = remainder
 *   oidc:idx:uid:<uid>          → SET of "<name>:<id>" (session lookup)
 *   oidc:idx:grant:<grantId>    → SET of "<name>:<id>" (family revocation)
 *
 * `consume` is the single-use marker for authorization codes and rotated
 * refresh tokens. It is written as its OWN key rather than by rewriting the
 * payload: a read-modify-write would let two replicas both persist an
 * unconsumed payload (last writer wins) and silently re-enable a code that
 * was already redeemed. `find` merges the marker in, so every replica
 * observes the same consumed state.
 *
 * Index entries are best-effort: a member whose target key has expired is
 * skipped and pruned on sight. Redis TTLs are the garbage collector.
 */
export type { RedisLike };

interface StoredPayload {
  payload: Record<string, unknown> & { consumed?: number; grantId?: string; uid?: string; userCode?: string };
}

export class RedisOidcAdapter implements Adapter {
  constructor(
    private readonly name: string,
    private readonly redis: RedisLike,
  ) {}

  private key(id: string): string {
    return `oidc:${this.name}:${id}`;
  }

  private consumedKey(id: string): string {
    return `oidc:consumed:${this.name}:${id}`;
  }

  async upsert(id: string, payload: Record<string, unknown>, expiresIn?: number): Promise<void> {
    const key = this.key(id);
    const json = JSON.stringify({ payload });

    if (expiresIn && expiresIn > 0) {
      await this.redis.set(key, json, 'EX', expiresIn);
    } else {
      await this.redis.set(key, json);
    }

    const p = payload as StoredPayload['payload'];
    if (p.grantId) {
      const index = `oidc:idx:grant:${p.grantId}`;
      await this.redis.sadd(index, `${this.name}:${id}`);
      if (expiresIn && expiresIn > 0) await this.keepIndexTtl(index, expiresIn);
    }
    if (p.uid) {
      const index = `oidc:idx:uid:${p.uid}`;
      await this.redis.sadd(index, `${this.name}:${id}`);
      if (expiresIn && expiresIn > 0) await this.keepIndexTtl(index, expiresIn);
    }
  }

  async find(id: string): Promise<Record<string, unknown> | undefined> {
    const raw = await this.redis.get(this.key(id));
    if (!raw) return undefined;
    const stored = JSON.parse(raw) as StoredPayload;

    // The consumption stamp lives beside the payload (see consume()).
    const consumed = await this.redis.get(this.consumedKey(id));
    if (consumed !== null) return { ...stored.payload, consumed: Number(consumed) };
    return stored.payload;
  }

  async findByUid(uid: string): Promise<Record<string, unknown> | undefined> {
    return this.findIndex(`oidc:idx:uid:${uid}`);
  }

  async findByUserCode(userCode: string): Promise<Record<string, unknown> | undefined> {
    return this.find(userCode);
  }

  /**
   * Mark single-use. Idempotent: the second consumer gets `SET NX` = no-op,
   * and the marker is what `find` reports — so a replay looks consumed on
   * every replica, not just the one that handled the first exchange.
   */
  async consume(id: string): Promise<void> {
    const key = this.key(id);
    if (!(await this.redis.get(key))) return;

    const consumedAt = String(Math.floor(Date.now() / 1000));
    const remaining = await this.redis.pttl(key);
    if (remaining > 0) {
      await this.redis.set(this.consumedKey(id), consumedAt, 'PX', remaining, 'NX');
    } else if (!(await this.redis.get(this.consumedKey(id)))) {
      // The payload itself has no expiry — mirror that on the marker.
      await this.redis.set(this.consumedKey(id), consumedAt);
    }
  }

  async destroy(id: string): Promise<void> {
    const key = this.key(id);
    const raw = await this.redis.get(key);
    if (raw) {
      const p = (JSON.parse(raw) as StoredPayload).payload;
      if (p.grantId) await this.redis.srem(`oidc:idx:grant:${p.grantId}`, `${this.name}:${id}`);
      if (p.uid) await this.redis.srem(`oidc:idx:uid:${p.uid}`, `${this.name}:${id}`);
    }
    await this.redis.del(key);
    await this.redis.del(this.consumedKey(id));
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    const index = `oidc:idx:grant:${grantId}`;
    const members = await this.redis.smembers(index);
    if (members.length === 0) {
      await this.redis.del(index);
      return;
    }

    // Read each member before deleting so the uid index is cleaned too —
    // otherwise a revoked session leaves a dead member hanging (findIndex
    // prunes it lazily, but this is the moment we know it is gone).
    const cleanup: Array<Promise<unknown>> = [];
    for (const member of members) {
      const [name, id] = member.split(':');
      if (!name || !id) continue;
      const raw = await this.redis.get(`oidc:${name}:${id}`);
      if (raw) {
        const p = (JSON.parse(raw) as StoredPayload).payload;
        if (p.uid) cleanup.push(this.redis.srem(`oidc:idx:uid:${p.uid}`, member));
      }
      cleanup.push(this.redis.del(`oidc:consumed:${name}:${id}`));
    }

    await this.redis.del(...members.map((m) => `oidc:${m}`));
    await this.redis.del(index);
    await Promise.all(cleanup);
  }

  /** Resolve an index set to the first live payload, pruning dead members. */
  private async findIndex(index: string): Promise<Record<string, unknown> | undefined> {
    for (const member of await this.redis.smembers(index)) {
      const [name, id] = member.split(':');
      const raw = name && id ? await this.redis.get(`oidc:${name}:${id}`) : null;
      if (!raw) {
        await this.redis.srem(index, member); // expired target — prune
        continue;
      }
      const stored = JSON.parse(raw) as StoredPayload;
      const consumed = await this.redis.get(`oidc:consumed:${name}:${id}`);
      return consumed !== null ? { ...stored.payload, consumed: Number(consumed) } : stored.payload;
    }
    return undefined;
  }

  /**
   * Give an index set a TTL matching the model, but only when it has none:
   * repeatedly shortening a shared grant index (the newest token is not the
   * longest-lived) would drop members that are still live.
   */
  private async keepIndexTtl(index: string, seconds: number): Promise<void> {
    if ((await this.redis.ttl(index)) < 0) await this.redis.pexpire(index, seconds * 1000);
  }
}
