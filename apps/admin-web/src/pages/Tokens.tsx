import { useCallback, useEffect, useState } from 'react';
import { api, type TokenSettingsView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { PageHeader } from '../components/PageHeader.js';
import { Alert, Button, IconButton, InputAdornment, Paper, TextField } from '@mui/material';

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
 * rows so the boot-time OIDC_TTL_* values apply again. MUI conversion
 * docs/16 phase 7; aria-labels ('… duration in minutes' etc.) are pinned
 * by the tests and kept verbatim.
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
          {error}{' '}
          <IconButton aria-label="dismiss error" size="small" onClick={() => setError(null)}>
            <span aria-hidden>×</span>
          </IconButton>
        </p>
      )}

      <Paper className="form-card" variant="outlined" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <h3 className="text-lg font-semibold">Token lifetimes</h3>
        <p className="hint">
          How long each credential lives. Saves apply to the <strong>next issued token</strong> — already-issued
          tokens keep their original expiry; no IdP restart is needed.
        </p>

        <div className="grid gap-4 md:grid-cols-3">
          <TextField
            label="Access token"
            type="number"
            size="small"
            slotProps={{ input: { 'aria-label': 'access token duration in minutes', endAdornment: <InputAdornment position="end">minutes</InputAdornment> } }}
            value={form.accessMinutes}
            onChange={(e) => set('accessMinutes', e.target.value)}
            disabled={busy || !settings}
            helperText={`JWT sent to services (${settings ? humanize(settings.accessTtl) : '…'} now, min 1m)`}
          />

          <TextField
            label="Refresh token"
            type="number"
            size="small"
            slotProps={{ input: { 'aria-label': 'refresh token duration in hours', endAdornment: <InputAdornment position="end">hours</InputAdornment> } }}
            value={form.refreshHours}
            onChange={(e) => set('refreshHours', e.target.value)}
            disabled={busy || !settings}
            helperText={`Rotated on every use (${settings ? humanize(settings.refreshTtl) : '…'} now, min 1h)`}
          />

          <TextField
            label="SSO session"
            type="number"
            size="small"
            slotProps={{ input: { 'aria-label': 'session duration in days', endAdornment: <InputAdornment position="end">days</InputAdornment> } }}
            value={form.sessionDays}
            onChange={(e) => set('sessionDays', e.target.value)}
            disabled={busy || !settings}
            helperText={`Idle SSO cookie lifetime (${settings ? humanize(settings.sessionTtl) : '…'} now, min 1h)`}
          />
        </div>

        {formError && (
          <Alert severity="warning" role="alert" className="field-error" icon={false}>
            {formError}
          </Alert>
        )}

        <div className="flex flex-wrap gap-2 items-center">
          <Button variant="contained" size="small" disabled={busy || !settings} onClick={() => void save()}>
            Save
          </Button>
          <Button
            variant="outlined"
            size="small"
            disabled={busy || !settings || settings.source === 'env'}
            onClick={() => void reset()}
          >
            Back to .env defaults
          </Button>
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
      </Paper>

      <Paper className="form-card" variant="outlined" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <h3 className="text-lg font-semibold">What these affect</h3>
        <ul className="list-inside list-disc flex flex-col gap-1 text-sm opacity-80">
          <li><strong>Access token</strong> — the per-service JWT (ES256). Short is safer: it is what services actually authorize on. Also sets the id_token lifetime.</li>
          <li><strong>Refresh token</strong> — how long a portal can keep refreshing without a new login. Rotated on every refresh; replaying a used one revokes the whole family.</li>
          <li><strong>SSO session</strong> — the IdP browser session. A shorter session means re-login prompts even while refresh tokens are still valid.</li>
        </ul>
        <p className="hint">
          Changes are audited to the Security trail (token_settings_updated / token_settings_reset).
        </p>
      </Paper>
    </section>
  );
}
