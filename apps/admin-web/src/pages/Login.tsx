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
            {busy ? <span className="loading loading-spinner loading-sm" /> : 'Sign in (dev)'}
          </button>
          <div className="divider my-0">or</div>
          <button type="button" className="btn btn-outline" onClick={startOidcLogin}>
            Sign in with SSO (OIDC)
          </button>
          <p className="hint text-center">
            dev form requires IDENTITY_DEV_MODE=true · OIDC works everywhere
          </p>
        </div>
      </form>
    </div>
  );
}
