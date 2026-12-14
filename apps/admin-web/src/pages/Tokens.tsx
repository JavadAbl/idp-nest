import { useCallback, useEffect, useState } from 'react';
import { api, type TokenSettingsView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { PageHeader } from '../components/PageHeader.js';

/** Server-side minimums (oidc.config.ts Joi schema) — mirrored client-side
 *  so the form rejects before the API has to. */
export const TTL_MIN = { access: 60, refresh: 3600, session: 3600 } as const;

/** Seconds → "2h 5m" style label (input unit is minutes server-agnostic). */
function humanize(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/** Form state: each TTL edited in its most natural unit. */
interface TokensForm {
  accessMinutes: string;
  refreshHours: string;
  sessionDays: string;
}

/** Effective settings → editable form values. */
function toForm(s: TokenSettingsView): TokensForm {
  return {
    accessMinutes: String(s.accessTtl / 60),
    refreshHours: String(s.refreshTtl / 3600),
    sessionDays: String(s.sessionTtl / 86400),
  };
}

/**
 * Tokens: runtime token-lifetime settings — access token, refresh token and
 * SSO session durations. Saves go to PUT /tokens/settings and take effect on
 * the NEXT issued token (already-issued tokens keep their exp); no IdP
 * restart is needed. The "back to .env defaults" button drops the override
 * rows so the boot-time OIDC_TTL_* values apply again.
 */
export function TokensPage() {
  const [settings, setSettings] = useState<TokenSettingsView | null>(null);
  const [form, setForm] = useState<TokensForm>({ accessMinutes: '', refreshHours: '', sessionDays: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const load = useCallback(async () => {
    try {
      const s = await api.tokenSettings();
      setSettings(s);
      setForm(toForm(s));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function set<K extends keyof TokensForm>(key: K, value: string): void {
    setForm((f) => ({ ...f, [key]: value }));
    setFormError(null);
  }

  /** Parse + validate the form; returns seconds or an error message. */
  function parseAndValidate(): { ok: true; values: { accessTtl: number; refreshTtl: number; sessionTtl: number } } | { ok: false; error: string } {
    const accessMinutes = Number(form.accessMinutes);
    const refreshHours = Number(form.refreshHours);
    const sessionDays = Number(form.sessionDays);
    if (!Number.isFinite(accessMinutes) || accessMinutes <= 0) return { ok: false, error: 'access token duration must be a positive number of minutes' };
    if (!Number.isFinite(refreshHours) || refreshHours <= 0) return { ok: false, error: 'refresh token duration must be a positive number of hours' };
    if (!Number.isFinite(sessionDays) || sessionDays <= 0) return { ok: false, error: 'session duration must be a positive number of days' };
    const accessTtl = Math.round(accessMinutes * 60);
    const refreshTtl = Math.round(refreshHours * 3600);
    const sessionTtl = Math.round(sessionDays * 86400);
    if (accessTtl < TTL_MIN.access) return { ok: false, error: `access token must be at least ${TTL_MIN.access / 60} minute(s)` };
    if (refreshTtl < TTL_MIN.refresh) return { ok: false, error: `refresh token must be at least ${TTL_MIN.refresh / 3600} hour(s)` };
    if (sessionTtl < TTL_MIN.session) return { ok: false, error: `session must be at least ${TTL_MIN.session / 3600} hour(s)` };
    if (refreshTtl <= accessTtl) return { ok: false, error: 'refresh token should outlive the access token' };
    if (sessionTtl > refreshTtl) return { ok: false, error: 'session cannot outlive the refresh token (the grant would die first)' };
    return { ok: true, values: { accessTtl, refreshTtl, sessionTtl } };
  }

  async function save(): Promise<void> {
    const parsed = parseAndValidate();
    if (!parsed.ok) {
      setFormError(parsed.error);
      return;
    }
    setBusy(true);
    try {
      const s = await api.updateTokenSettings(parsed.values);
      setSettings(s);
      setForm(toForm(s));
      setFormError(null);
      toast('Token settings saved — applies to the next issued token', 'ok');
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function reset(): Promise<void> {
    setBusy(true);
    try {
      await api.resetTokenSettings();
      await load();
      toast('Overrides dropped — .env defaults in effect', 'ok');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Tokens"
        desc="Runtime token-lifetime settings — access, refresh and SSO session durations; saves apply to the next issued token."
      />
      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}

      <div className="form-card">
        <div className="card-body flex flex-col gap-4">
        <h3 className="font-semibold text-lg">Token lifetimes</h3>
        <p className="hint">
          How long each credential lives. Saves apply to the <strong>next issued token</strong> — already-issued
          tokens keep their original expiry; no IdP restart is needed.
        </p>

        <div className="grid gap-4 md:grid-cols-3">
          <label className="field">
            <span className="label-text">Access token</span>
            <div className="join">
              <input
                className="input input-bordered input-sm join-item w-24"
                type="number"
                min={1}
                step="1"
                inputMode="numeric"
                aria-label="access token duration in minutes"
                value={form.accessMinutes}
                onChange={(e) => set('accessMinutes', e.target.value)}
                disabled={busy || !settings}
              />
              <span className="btn btn-sm join-item pointer-events-none">minutes</span>
            </div>
            <span className="field-help">JWT sent to services ({settings ? humanize(settings.accessTtl) : '…'} now, min 1m)</span>
          </label>

          <label className="field">
            <span className="label-text">Refresh token</span>
            <div className="join">
              <input
                className="input input-bordered input-sm join-item w-24"
                type="number"
                min={1}
                step="0.5"
                inputMode="decimal"
                aria-label="refresh token duration in hours"
                value={form.refreshHours}
                onChange={(e) => set('refreshHours', e.target.value)}
                disabled={busy || !settings}
              />
              <span className="btn btn-sm join-item pointer-events-none">hours</span>
            </div>
            <span className="field-help">Rotated on every use ({settings ? humanize(settings.refreshTtl) : '…'} now, min 1h)</span>
          </label>

          <label className="field">
            <span className="label-text">SSO session</span>
            <div className="join">
              <input
                className="input input-bordered input-sm join-item w-24"
                type="number"
                min={0.5}
                step="0.5"
                inputMode="decimal"
                aria-label="session duration in days"
                value={form.sessionDays}
                onChange={(e) => set('sessionDays', e.target.value)}
                disabled={busy || !settings}
              />
              <span className="btn btn-sm join-item pointer-events-none">days</span>
            </div>
            <span className="field-help">Idle SSO cookie lifetime ({settings ? humanize(settings.sessionTtl) : '…'} now, min 1h)</span>
          </label>
        </div>

        {formError && (
          <p className="alert alert-warning text-sm" role="alert">
            {formError}
          </p>
        )}

        <div className="flex flex-wrap gap-2 items-center">
          <button className="btn btn-primary btn-sm" disabled={busy || !settings} onClick={() => void save()}>
            Save
          </button>
          <button
            className="btn btn-outline btn-sm"
            disabled={busy || !settings || settings.source === 'env'}
            onClick={() => void reset()}
          >
            Back to .env defaults
          </button>
          {settings && (
            <span className="meta">
              {settings.source === 'db' ? (
                <>
                  console override active
                  {settings.updatedAt && <> · saved {new Date(settings.updatedAt).toLocaleString()} by {settings.updatedBy ?? '—'}</>}
                </>
              ) : (
                <>.env boot defaults in effect (OIDC_TTL_ACCESS / _REFRESH / _SESSION)</>
              )}
            </span>
          )}
        </div>
        </div>
      </div>

      <div className="form-card">
        <div className="card-body flex flex-col gap-4">
        <h3 className="font-semibold text-lg">What these affect</h3>
        <ul className="list-disc list-inside text-sm opacity-80 flex flex-col gap-1">
          <li><strong>Access token</strong> — the per-service JWT (ES256). Short is safer: it is what services actually authorize on. Also sets the id_token lifetime.</li>
          <li><strong>Refresh token</strong> — how long a portal can keep refreshing without a new login. Rotated on every refresh; replaying a used one revokes the whole family.</li>
          <li><strong>SSO session</strong> — the IdP browser session. A shorter session means re-login prompts even while refresh tokens are still valid.</li>
        </ul>
        <p className="hint">
          Changes are audited to the Security trail (token_settings_updated / token_settings_reset).
        </p>
        </div>
      </div>
    </section>
  );
}
