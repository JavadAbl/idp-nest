import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { Configs } from '#common/config/config.type.js';

/** Persisted token lifetime settings (seconds). Everything the admin console
 *  can tune at runtime; every field is optional — absent = env boot default. */
export interface TokenSettings {
  /** JWT access token (+ id_token) lifetime. */
  accessTtl: number;
  /** Refresh token (and grant) lifetime. */
  refreshTtl: number;
  /** SSO session lifetime. */
  sessionTtl: number;
}

/** Same fields plus provenance for the console UI. */
export interface TokenSettingsView extends TokenSettings {
  /** 'env' = boot default in effect (no DB row); 'db' = console override. */
  source: 'env' | 'db';
  updatedAt: string | null;
  updatedBy: string | null;
}

/** Hard floor: the Joi schema in oidc.config.ts enforces the same minimums
 *  at boot, so the console cannot persist anything the process would have
 *  rejected as an environment variable. */
export const TOKEN_TTL_MIN = { access: 60, refresh: 3600, session: 3600 } as const;

/** How long a replica trusts its in-memory snapshot of the settings table.
 *  The admin API invalidates on write locally; OTHER replicas converge
 *  within this window. Cheap: token issuance reads the cached object, no
 *  DB round-trip on the hot path. */
const SETTINGS_CACHE_TTL_MS = 5_000;

/**
 * Runtime-editable token lifetimes (admin console → Tokens section).
 *
 * The oidc-provider instance is built ONCE at boot, so TTLs cannot be plain
 * config numbers if admins must change them without a restart: the provider
 * factory registers ttl entries as FUNCTIONS (see oidc-provider.factory.ts)
 * that call ttlFor() on every issuance. This service is the value source:
 *
 *   env OIDC_TTL_*  → boot default (also the fallback on every read error)
 *   AppSetting row  → console override, wins until deleted
 *
 * Because the value is read per issuance, a save takes effect on the NEXT
 * issued token — already-issued tokens keep their original exp (as they
 * must: JWTs are immutable).
 */
@Injectable()
export class TokenSettingsService {
  private readonly logger = new Logger(TokenSettingsService.name);

  /** Env boot defaults — captured once; the source of truth when no DB row. */
  private readonly envDefaults: TokenSettings;

  /** Cached snapshot + when it was fetched. Zero means "never". */
  private snapshot: TokenSettingsView | null = null;
  private snapshotAt = 0;

  constructor(
    private readonly prisma: PrismaProvider,
    configService: ConfigService<Configs>,
  ) {
    const oidc = configService.getOrThrow<OidcConfigs>('oidc');
    this.envDefaults = {
      accessTtl: oidc.ttlAccess,
      refreshTtl: oidc.ttlRefresh,
      sessionTtl: oidc.ttlSession,
    };
  }

  /** The three AppSetting keys this service owns. */
  private static readonly KEYS = {
    accessTtl: 'token.ttl.access',
    refreshTtl: 'token.ttl.refresh',
    sessionTtl: 'token.ttl.session',
  } as const;

  /** Current effective settings (cached ≤5s). Never throws: on a DB error
   *  the last good snapshot — or env defaults — keeps tokens flowing. */
  async get(): Promise<TokenSettingsView> {
    if (this.snapshot && Date.now() - this.snapshotAt < SETTINGS_CACHE_TTL_MS) {
      return this.snapshot;
    }
    try {
      const rows = await this.prisma.appSetting.findMany({
        where: { key: { in: Object.values(TokenSettingsService.KEYS) } },
      });
      const byKey = new Map(rows.map((r) => [r.key, r]));
      const num = (key: string, fallback: number): number => {
        const row = byKey.get(key);
        if (!row) return fallback;
        try {
          const parsed = JSON.parse(row.value) as number;
          return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
        } catch {
          return fallback; // corrupt row → env default, not a boot failure
        }
      };
      this.snapshot = {
        accessTtl: num(TokenSettingsService.KEYS.accessTtl, this.envDefaults.accessTtl),
        refreshTtl: num(TokenSettingsService.KEYS.refreshTtl, this.envDefaults.refreshTtl),
        sessionTtl: num(TokenSettingsService.KEYS.sessionTtl, this.envDefaults.sessionTtl),
        source: rows.length > 0 ? 'db' : 'env',
        updatedAt: rows.length > 0 ? rows.map((r) => r.updatedAt).sort().at(-1)!.toISOString() : null,
        updatedBy: rows.length > 0 ? rows.map((r) => r.updatedBy).sort().at(-1)! : null,
      };
      this.snapshotAt = Date.now();
      return this.snapshot;
    } catch (err) {
      // Read failures must never break token issuance: serve what we have.
      this.logger.warn(`settings read failed, serving ${this.snapshot ? 'stale snapshot' : 'env defaults'}: ${err}`);
      if (!this.snapshot) {
        this.snapshot = { ...this.envDefaults, source: 'env', updatedAt: null, updatedBy: null };
        this.snapshotAt = Date.now();
      }
      return this.snapshot;
    }
  }

  /** Hot-path accessor for the provider's ttl functions: effective value,
   *  env default if anything goes wrong. Sync on purpose — oidc-provider's
   *  ttl entries must return the number, not a promise. */
  ttlFor(kind: 'access' | 'refresh' | 'session'): number {
    void this.get(); // refresh the snapshot if stale (fire-and-forget)
    const snap = this.snapshot ?? { ...this.envDefaults };
    switch (kind) {
      case 'access':
        return snap.accessTtl;
      case 'refresh':
        return snap.refreshTtl;
      case 'session':
        return snap.sessionTtl;
    }
  }

  /** Persist a console override (validation done by the controller DTO;
   *  defensive re-checks here — the DB is the last line of defense). */
  async update(input: Partial<TokenSettings>, updatedBy: string): Promise<TokenSettingsView> {
    const data: Record<string, number> = {};
    if (input.accessTtl !== undefined) {
      if (input.accessTtl < TOKEN_TTL_MIN.access) {
        throw new RangeError(`access token TTL must be ≥ ${TOKEN_TTL_MIN.access}s`);
      }
      data[TokenSettingsService.KEYS.accessTtl] = input.accessTtl;
    }
    if (input.refreshTtl !== undefined) {
      if (input.refreshTtl < TOKEN_TTL_MIN.refresh) {
        throw new RangeError(`refresh token TTL must be ≥ ${TOKEN_TTL_MIN.refresh}s`);
      }
      data[TokenSettingsService.KEYS.refreshTtl] = input.refreshTtl;
    }
    if (input.sessionTtl !== undefined) {
      if (input.sessionTtl < TOKEN_TTL_MIN.session) {
        throw new RangeError(`session TTL must be ≥ ${TOKEN_TTL_MIN.session}s`);
      }
      data[TokenSettingsService.KEYS.sessionTtl] = input.sessionTtl;
    }
    if (Object.keys(data).length === 0) {
      throw new RangeError('nothing to update');
    }

    await this.prisma.$transaction(
      Object.entries(data).map(([key, value]) =>
        this.prisma.appSetting.upsert({
          where: { key },
          update: { value: JSON.stringify(value), updatedBy },
          create: { key, value: JSON.stringify(value), updatedBy },
        }),
      ),
    );

    // The writer sees its own change immediately; other replicas within 5s.
    this.snapshot = null;
    this.snapshotAt = 0;
    return this.get();
  }

  /** Drop all overrides → back to env boot defaults. */
  async reset(updatedBy: string): Promise<TokenSettingsView> {
    await this.prisma.appSetting.deleteMany({
      where: { key: { in: Object.values(TokenSettingsService.KEYS) } },
    });
    this.snapshot = null;
    this.snapshotAt = 0;
    return this.get();
  }
}
