/**
 * Service-side client for the IdP's shared Redis deny-list (docs/05
 * "hard guarantee" layer): on high-security routes the guard adds ONE
 * extra Redis GET to the broker-fed local DenyCacheService — a revocation
 * is then visible the moment the IdP writes it, with no broker lag.
 *
 * Key layout mirrors the IdP's SharedDenyListService:
 *   iam:denylist:sid:<sid>   (TTL = longest AT TTL + skew)
 *
 * OPT-IN per service: constructed only when the service sets
 * `sharedDenyListRedisUrl` in IamSdkModule.forRoot. A missing connection
 * or a Redis error fails OPEN — the local deny-cache still covers the
 * route; bricking a protected API because Redis blipped would trade a
 * bounded availability loss for an unbounded one.
 */

/** The minimal ioredis surface this client needs. */
export interface SharedDenyListRedis {
  get(key: string): Promise<string | null>;
}

/** DI token: the guard injects this (null-able), so host modules that
 * resolve IamGuard in their own injector find a provider, not a mystery
 * class parameter. */
export const SHARED_DENY_LIST = Symbol('IAM_SHARED_DENY_LIST');

export class SharedDenyListClient {
  #redis: SharedDenyListRedis | null = null;

  /** Accepts a Redis URL (production) or an existing client (tests/DI). */
  constructor(config: string | { redis: SharedDenyListRedis } | undefined) {
    if (typeof config === 'object' && config !== null) {
      this.#redis = config.redis;
      return;
    }
    void this.connect(config);
  }

  private async connect(redisUrl: string | undefined): Promise<void> {
    if (!redisUrl) return;
    try {
      const mod = (await import('ioredis')) as unknown as {
        default: new (url: string, opts?: Record<string, unknown>) => SharedDenyListRedis;
      };
      this.#redis = new mod.default(redisUrl, {
        maxRetriesPerRequest: 2,
        lazyConnect: false,
      });
    } catch {
      // import/instantiation failure — stay unconfigured (fail open).
    }
  }

  /** No-op when the option was not set (the common case). */
  isConfigured(): boolean {
    return this.#redis !== null;
  }

  async isSidDenied(sid: string | undefined): Promise<boolean> {
    if (!sid || !this.#redis) return false;
    try {
      return (await this.#redis.get(`iam:denylist:sid:${sid}`)) !== null;
    } catch {
      return false; // fail open — local deny-cache still guards the route
    }
  }
}
