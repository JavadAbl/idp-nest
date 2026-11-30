import { useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthContext.js';
import { startOidcLogin } from './OidcCallback.js';

/**
 * Dev-mode login: credentials → POST /api/auth/dev-admin-token → Bearer.
 * The IdP gates that endpoint on IDENTITY_DEV_MODE=true. Production will
 * replace the submit handler with an OIDC redirect — same context shape.
 */
export function LoginPage() {
  const { login } = useAuth();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="login" onSubmit={submit}>
        <h1>IdP Admin Console</h1>
        {error && <p className="error" role="alert">{error}</p>}
        <label>
          Username
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
        </label>
        <label>
          Password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in (dev)'}</button>
        <hr />
        <button type="button" className="secondary" onClick={startOidcLogin}>
          Sign in with SSO (OIDC)
        </button>
        <p className="hint">dev form requires IDENTITY_DEV_MODE=true · OIDC works everywhere</p>
      </form>
    </div>
  );
}
