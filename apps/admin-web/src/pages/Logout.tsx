import { useCallback, useEffect, useState } from 'react';
import { api, type LogoutMode, type LogoutSettingsView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { PageHeader } from '../components/PageHeader.js';
import { Button, FormControlLabel, IconButton, Paper, Radio, RadioGroup } from '@mui/material';

/**
 * Logout: chooses how RP-initiated logout (/oidc/session/end) behaves for
 * every client. Two flows:
 *  - 'all-apps' (default) — sign-out is unconditional; the page offers only
 *                 one action, and a request with a valid id_token_hint
 *                 auto-submits it so the user sees a brief "please wait" hop
 *                 instead of a dialog.
 *  - 'choice'   — standard confirmation page with "sign out of everything"
 *                 and "stay signed in" (the stay branch drops ONLY the
 *                 requesting client's grant; the IdP session survives).
 * Saves go to PUT /logout/settings and take effect on the next logout page
 * render (no IdP restart). Writes are audited as logout_settings_updated.
 */
export function LogoutPage() {
  const [settings, setSettings] = useState<LogoutSettingsView | null>(null);
  const [mode, setMode] = useState<LogoutMode>('all-apps');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const load = useCallback(async () => {
    try {
      const s = await api.logoutSettings();
      setSettings(s);
      setMode(s.mode);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(): Promise<void> {
    setBusy(true);
    try {
      const s = await api.updateLogoutSettings({ mode });
      setSettings(s);
      setError(null);
      toast('Logout flow saved — applies to the next logout page render', 'ok');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <PageHeader title="Logout" />
      {error && (
        <p className="error" role="alert">
          {error}{' '}
          <IconButton aria-label="dismiss error" size="small" onClick={() => setError(null)}>
            <span aria-hidden>×</span>
          </IconButton>
        </p>
      )}

      <Paper className="form-card" variant="outlined" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <h3 className="text-lg font-semibold">Sign-out flow</h3>
        <p className="hint">
          What happens when a signed-in user is sent to the IdP&apos;s end-session endpoint.
          Applies to every client; the next logout page render uses the new value, no restart needed.
        </p>

        <RadioGroup
          aria-label="logout flow"
          value={mode}
          onChange={(e) => setMode(e.target.value as LogoutMode)}
        >
          <FormControlLabel
            value="all-apps"
            disabled={busy || !settings}
            control={<Radio />}
            label="Sign out of all apps (flow 2 — unconditional, default)"
          />
          <p className="hint" style={{ marginLeft: 32, marginTop: -4 }}>
            Ends the whole IdP session every time, logging the user out of every app. A request that
            carries a valid <code>id_token_hint</code> auto-submits (the user sees only a brief
            &ldquo;please wait&rdquo; hop); a request with only <code>client_id</code> shows a single
            sign-out button so no click is skipped without user confirmation.
          </p>

          <FormControlLabel
            value="choice"
            disabled={busy || !settings}
            control={<Radio />}
            label="Ask the user (flow 1 — choice)"
          />
          <p className="hint" style={{ marginLeft: 32, marginTop: -4 }}>
            Shows <strong>sign out of everything</strong> and <strong>stay signed in</strong>. Choosing
            &ldquo;stay signed in&rdquo; drops only the requesting app&apos;s grant — the IdP session and
            other apps stay signed in. This is oidc-provider&apos;s standard confirmation page.
          </p>
        </RadioGroup>

        <div className="flex flex-wrap gap-2 items-center">
          <Button
            variant="contained"
            size="small"
            disabled={busy || !settings || settings.mode === mode}
            onClick={() => void save()}
          >
            Save
          </Button>
          {settings && (
            <span className="meta">
              {settings.source === 'db' ? (
                <>
                  console override active
                  {settings.updatedAt && <> · saved {new Date(settings.updatedAt).toLocaleString()} by {settings.updatedBy ?? '—'}</>}
                </>
              ) : (
                <>built-in default in effect (all-apps)</>
              )}
            </span>
          )}
        </div>
      </Paper>

      <Paper className="form-card" variant="outlined" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <h3 className="text-lg font-semibold">What these affect</h3>
        <ul className="list-inside list-disc flex flex-col gap-1 text-sm opacity-80">
          <li><strong>Sign out of all apps</strong> — default and least surprising for end users: sign-out always ends the SSO session, revokes every grant, and notifies every client via back-channel and broker.</li>
          <li><strong>Ask the user</strong> — supports app-local sign-out (requesting app only) alongside global sign-out; matches the standard OIDC RP-initiated logout dialog.</li>
        </ul>
        <p className="hint">
          Changes are audited to the Security trail (logout_settings_updated).
        </p>
      </Paper>
    </section>
  );
}
