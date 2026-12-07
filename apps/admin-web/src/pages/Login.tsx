import { useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthContext.js';

/**
 * The IdP admin console login — credentials → POST /api/auth/admin-token →
 * Bearer. The admin is an env-defined identity on the IdP
 * (IDP_ADMIN_USERNAME / IDP_ADMIN_PASSWORD), independent of local and AD
 * users: no SSO/OIDC login, no DB user row, works in every environment.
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
    <div className="min-h-screen grid place-items-center bg-neutral">
      <form className="card w-90 max-w-[90vw] bg-base-100 shadow-xl" onSubmit={submit}>
        <div className="card-body gap-4">
          <h1 className="card-title text-xl">IdP Admin Console</h1>
          {error && <p className="error" role="alert">{error}</p>}
          <label className="form-control w-full">
            <div className="label pb-1"><span className="label-text">Username</span></div>
            <input
              className="input input-bordered w-full"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </label>
          <label className="form-control w-full">
            <div className="label pb-1"><span className="label-text">Password</span></div>
            <input
              className="input input-bordered w-full"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          <button className="btn btn-primary" disabled={busy}>
            {busy ? <span className="loading loading-spinner loading-sm" /> : 'Sign in'}
          </button>
          <p className="hint text-center">
            the IdP admin is configured in the IdP's .env — not a local or AD user
          </p>
        </div>
      </form>
    </div>
  );
}
