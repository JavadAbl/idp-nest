import { Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/** How RP-initiated logout (/oidc/session/end) treats the user's choice.
 *
 *  - 'all-apps' — default. Sign-out is unconditional: the page has a single
 *                 action, and when the request carries a valid id_token_hint
 *                 the page auto-submits (an invisible "please wait" hop) so
 *                 the user is never offered a choice.
 *  - 'choice'   — the confirmation page offers "yes, sign out of everything"
 *                 and "no, stay signed in" (the 'no' branch drops only the
 *                 requesting client's grant and keeps the IdP session alive). */
export const LOGOUT_MODES = ['choice', 'all-apps'] as const;
export type LogoutMode = (typeof LOGOUT_MODES)[number];

export interface LogoutSettingsView {
  mode: LogoutMode;
  /** 'env' = built-in default in effect (no DB row); 'db' = console override. */
  source: 'env' | 'db';
  updatedAt: string | null;
  updatedBy: string | null;
}

/** Persisted AppSetting key. */
const KEY = 'logout.mode';
const DEFAULT_MODE: LogoutMode = 'all-apps';

/** How long a replica trusts its in-memory snapshot of the setting. The
 *  writer invalidates locally; other replicas converge within this window. */
const SETTINGS_CACHE_TTL_MS = 5_000;

/**
 * Runtime-editable logout flow (admin console → Logout).
 *
 * The oidc-provider instance is built once at boot, so the mode cannot be a
 * static config value if admins must switch it without a restart: the
 * provider's logoutSource hook awaits get() on every render, and the 5s
 * cache keeps that cheap while still picking up a console save almost
 * immediately (across replicas too).
 */
@Injectable()
export class LogoutSettingsService {
  private readonly logger = new Logger(LogoutSettingsService.name);

  private snapshot: LogoutSettingsView | null = null;
  private snapshotAt = 0;

  constructor(private readonly prisma: PrismaProvider) {}

  private isMode(value: unknown): value is LogoutMode {
    return typeof value === 'string' && (LOGOUT_MODES as readonly string[]).includes(value);
  }

  /** Current effective setting (cached ≤5s). Never throws: on a DB error the
   *  last good snapshot — or the built-in default — keeps logout working. */
  async get(): Promise<LogoutSettingsView> {
    if (this.snapshot && Date.now() - this.snapshotAt < SETTINGS_CACHE_TTL_MS) {
      return this.snapshot;
    }
    try {
      const row = await this.prisma.appSetting.findUnique({ where: { key: KEY } });
      let mode: LogoutMode = DEFAULT_MODE;
      if (row) {
        try {
          const parsed = JSON.parse(row.value) as unknown;
          if (this.isMode(parsed)) mode = parsed;
        } catch {
          // corrupt row → built-in default, not a broken logout page
        }
      }
      this.snapshot = {
        mode,
        source: row ? 'db' : 'env',
        updatedAt: row ? row.updatedAt.toISOString() : null,
        updatedBy: row ? row.updatedBy : null,
      };
      this.snapshotAt = Date.now();
      return this.snapshot;
    } catch (err) {
      this.logger.warn(
        `logout settings read failed, serving ${this.snapshot ? 'stale snapshot' : 'default'}: ${err}`,
      );
      if (!this.snapshot) {
        this.snapshot = { mode: DEFAULT_MODE, source: 'env', updatedAt: null, updatedBy: null };
        this.snapshotAt = Date.now();
      }
      return this.snapshot;
    }
  }

  /** Persist a console override. Validation is defensive: the controller DTO
   *  rejects unknown modes first, but the DB write is the last line of defense. */
  async update(input: { mode?: LogoutMode }, updatedBy: string): Promise<LogoutSettingsView> {
    if (!this.isMode(input.mode)) {
      throw new RangeError(`unsupported logout mode: ${String(input.mode)}`);
    }
    await this.prisma.appSetting.upsert({
      where: { key: KEY },
      update: { value: JSON.stringify(input.mode), updatedBy },
      create: { key: KEY, value: JSON.stringify(input.mode), updatedBy },
    });
    // The writer sees its own change immediately; other replicas within 5s.
    this.snapshot = null;
    this.snapshotAt = 0;
    return this.get();
  }
}
