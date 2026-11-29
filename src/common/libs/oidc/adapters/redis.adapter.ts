import type { Adapter } from 'oidc-provider';

/**
 * Redis adapter for oidc-provider (docs/05: Redis holds all ephemeral
 * protocol state in prod — codes, sessions, tokens; Postgres holds the
 * durable registry). Selected by the provider factory when REDIS_URL is
 * set; the memory adapter stays the dev/test default.
 *
 * Layout (no sorted sets — keeps the command surface basic and testable):
 *   oidc:<name>:<id>            → JSON payload, TTL = model TTL
 *   oidc:idx:uid:<uid>          → SET of "<name>:<id>" (session lookup)
 *   oidc:idx:grant:<grantId>    → SET of "<name>:<id>" (family revocation)
 *
 * Index entries are best-effort: a member whose target key has expired is
 * skipped and pruned on sight. Redis TTLs are the garbage collector.
 */

/** Minimal async surface we use — satisfied by ioredis and ioredis-mock. */
export interface RedisLike {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', ttl: number): Promise<unknown>;
  setWithoutTtl(key: string, value: string): Promise<unknown>;
  ttl(key: string): Promise<number>;
  del(...keys: string[]): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<number>;
  srem(key: string, ...members: string[]): Promise<number>;
  smembers(key: string): Promise<string[]>;
}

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

  async upsert(id: string, payload: Record<string, unknown>, expiresIn?: number): Promise<void> {
    const json = JSON.stringify({ payload });
    const value = expiresIn && expiresIn > 0 ? await this.redis.set(this.key(id), json, 'EX', expiresIn) : await this.redis.setWithoutTtl(this.key(id), json);
    void value;

    const p = payload as StoredPayload['payload'];
    if (p.grantId) {
      await this.redis.sadd(`oidc:idx:grant:${p.grantId}`, `${this.name}:${id}`);
    }
    if (p.uid) {
      await this.redis.sadd(`oidc:idx:uid:${p.uid}`, `${this.name}:${id}`);
    }
  }

  async find(id: string): Promise<Record<string, unknown> | undefined> {
    const raw = await this.redis.get(this.key(id));
    if (!raw) return undefined;
    return (JSON.parse(raw) as StoredPayload).payload;
  }

  async findByUid(uid: string): Promise<Record<string, unknown> | undefined> {
    return this.findIndex(`oidc:idx:uid:${uid}`);
  }

  async findByUserCode(userCode: string): Promise<Record<string, unknown> | undefined> {
    return this.find(userCode);
  }

  async consume(id: string): Promise<void> {
    const raw = await this.redis.get(this.key(id));
    if (!raw) return;
    const stored = JSON.parse(raw) as StoredPayload;
    stored.payload.consumed = Math.floor(Date.now() / 1000);
    const ttl = await this.redis.ttl(this.key(id));
    if (ttl > 0) {
      await this.redis.set(this.key(id), JSON.stringify(stored), 'EX', ttl);
    } else {
      await this.redis.setWithoutTtl(this.key(id), JSON.stringify(stored));
    }
  }

  async destroy(id: string): Promise<void> {
    const raw = await this.redis.get(this.key(id));
    if (raw) {
      const p = (JSON.parse(raw) as StoredPayload).payload;
      if (p.grantId) await this.redis.srem(`oidc:idx:grant:${p.grantId}`, `${this.name}:${id}`);
      if (p.uid) await this.redis.srem(`oidc:idx:uid:${p.uid}`, `${this.name}:${id}`);
    }
    await this.redis.del(this.key(id));
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    const index = `oidc:idx:grant:${grantId}`;
    const members = await this.redis.smembers(index);
    const keys = members.map((m) => `oidc:${m}`);
    if (keys.length > 0) await this.redis.del(...keys);
    await this.redis.del(index);
  }

  /** Resolve an index set to the first live payload, pruning dead members. */
  private async findIndex(index: string): Promise<Record<string, unknown> | undefined> {
    for (const member of await this.redis.smembers(index)) {
      const [name, id] = member.split(':');
      const raw = await this.redis.get(`oidc:${name}:${id}`);
      if (raw) return (JSON.parse(raw) as StoredPayload).payload;
      await this.redis.srem(index, member); // expired target — prune
    }
    return undefined;
  }
}
