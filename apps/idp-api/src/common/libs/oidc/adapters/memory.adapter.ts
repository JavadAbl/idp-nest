import type { Adapter } from 'oidc-provider';

/**
 * In-memory oidc-provider adapter — a TEST DOUBLE ONLY.
 *
 * Nothing selects this at runtime: the provider factory always uses
 * RedisOidcAdapter, because the IdP runs as several replicas and protocol
 * state must be visible to all of them. Keeping the class lets the contract
 * suite prove `memory ≡ redis` semantics (redis.adapter.spec.ts) without a
 * server, and gives tests a store they can inspect.
 *
 * Interface confirmed against oidc-provider 9.15.1 (@types/oidc-provider):
 *   upsert / find / findByUid / findByUserCode / consume / destroy / revokeByGrantId
 */

interface StoredPayload {
  payload: Record<string, unknown> & { consumed?: number; grantId?: string; uid?: string };
  expiresIn?: number;
}

export class MemoryOidcAdapter implements Adapter {
  private static stores = new Map<string, Map<string, StoredPayload>>();

  constructor(private readonly name: string) {}

  private get store(): Map<string, StoredPayload> {
    let store = MemoryOidcAdapter.stores.get(this.name);
    if (!store) {
      store = new Map();
      MemoryOidcAdapter.stores.set(this.name, store);
    }
    return store;
  }

  async upsert(id: string, payload: Record<string, unknown>, expiresIn?: number): Promise<void> {
    this.store.set(id, { payload: { ...payload }, expiresIn });
  }

  async find(id: string): Promise<Record<string, unknown> | undefined> {
    const entry = this.store.get(id);
    return entry ? { ...entry.payload } : undefined;
  }

  async findByUid(uid: string): Promise<Record<string, unknown> | undefined> {
    // Sessions are upserted with id = jti and payload.uid — check both shapes.
    const byId = this.store.get(uid);
    if (byId) return { ...byId.payload };
    for (const entry of this.store.values()) {
      if (entry.payload.uid === uid) return { ...entry.payload };
    }
    return undefined;
  }

  async findByUserCode(userCode: string): Promise<Record<string, unknown> | undefined> {
    return this.find(userCode);
  }

  async consume(id: string): Promise<void> {
    const entry = this.store.get(id);
    if (entry) entry.payload.consumed = Math.floor(Date.now() / 1000);
  }

  async destroy(id: string): Promise<void> {
    this.store.delete(id);
    // Session destroy may arrive with either the jti or the uid.
    for (const [key, entry] of this.store) {
      if (entry.payload.uid === id) this.store.delete(key);
    }
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    // Family revocation: sweep every store and drop entries tied to the grant.
    for (const store of MemoryOidcAdapter.stores.values()) {
      for (const [id, entry] of store) {
        if (entry.payload.grantId === grantId) store.delete(id);
      }
    }
  }
}

export type OidcAdapterFactory = (name: string) => Adapter;
