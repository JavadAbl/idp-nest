'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * The dummy portal: sign in with the IdP (OIDC code flow + PKCE), then try
 * the claim-guarded actions. This is the manual face of the claims-sync
 * test — grant/revoke in the admin console, hit refresh here, watch the
 * claims[] and the 200/403s follow.
 */
interface Me {
  sub: string;
  username?: string;
  claims: string[];
  sid?: string;
}

/** The decoded access token, echoed by /api/auth/token. */
interface TokenView {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  issuedAt: string | null;
  expiresAt: string | null;
  lifetimeSeconds: number | null;
  secondsLeft: number | null;
}

/** The wire response of GET /oidc/me, echoed by /api/auth/userinfo. */
interface UserinfoView {
  endpoint: string;
  status: number;
  body: Record<string, unknown>;
  wwwAuthenticate: string | null;
}

export default function Home() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<string | null>(null);
  const [userinfoView, setUserinfoView] = useState<UserinfoView | null>(null);
  const [catalogResult, setCatalogResult] = useState<string | null>(null);
  const [tokenView, setTokenView] = useState<TokenView | null>(null);

  const loadMe = useCallback(async () => {
    const res = await fetch('/api/auth/me');
    setMe(res.ok ? await res.json() : null);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  async function refresh() {
    const res = await fetch('/api/auth/refresh', { method: 'POST' });
    if (res.ok) {
      setMe(await res.json());
      setResult('refreshed — claims below are from the NEW access token');
    } else {
      setResult(`refresh failed: ${res.status}`);
    }
  }

  /**
   * UserInfo (docs/14 §1.4.1) — the profile call a standard OIDC library
   * makes after the code exchange. Unlike claims[] above, this is read live
   * from the IdP: it reflects the user record now, not at token-issue time.
   */
  async function loadUserinfo() {
    const res = await fetch('/api/auth/userinfo');
    const view = (await res.json().catch(() => null)) as UserinfoView | null;
    if (!res.ok || !view) {
      setUserinfoView(null);
      setResult(`UserInfo: ${res.status} — session expired, click refresh first`);
      return;
    }
    setUserinfoView(view);
    setResult(`GET ${new URL(view.endpoint).pathname} → ${view.status}`);
  }

  /**
   * Publish this service's claim catalog to the IdP over the broker
   * (iam.claims.catalog.sync). What used to be seed data is now a live
   * declaration: the IdP creates/refreshes the hr.* catalog entries, and
   * its reconciliation retires anything we stop declaring. Needs RabbitMQ
   * (infra from compose.dev.yml, amqp://localhost:5672).
   */
  async function publishCatalog() {
    setCatalogResult(null);
    const res = await fetch('/api/catalog/publish', { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      setCatalogResult(`catalog published ✓ — ${body.published} claim(s) declared to the IdP: ${(body.claims ?? []).join(', ')}`);
    } else {
      setCatalogResult(`publish failed: ${res.status} — ${body.error ?? 'unknown error'}`);
    }
  }

  /**
   * Decode the session's access token (docs/14 §1.4) — the server route
   * returns the JOSE header + claims and the expiry arithmetic, never the
   * encoded JWT. Toggling shows what the resource actually verifies.
   */
  async function loadToken() {
    const res = await fetch('/api/auth/token');
    const view = (await res.json().catch(() => null)) as TokenView | null;
    if (!res.ok || !view) {
      setTokenView(null);
      setResult(`decoded token: ${res.status} — session expired, click refresh first`);
      return;
    }
    setTokenView(view);
    setResult(`decoded access token — ${view.secondsLeft ?? '?'}s left of ${view.lifetimeSeconds ?? '?'}s`);
  }

  async function tryAction(path: string, label: string) {
    const res = await fetch(path);
    const body = await res.json().catch(() => ({}));
    setResult(`${label}: ${res.status} ${res.ok ? '✓ allowed' : `✗ ${body.error ?? ''}`}`);
    if (res.status === 401) setResult(`${label}: 401 — session expired, click refresh first`);
  }

  /**
   * Sign out of BOTH this app and the IdP.
   *
   * A full navigation — not fetch(). The route clears our cookie and then
   * redirects to the IdP's end_session endpoint, ending the SSO session that
   * would otherwise let the very next "Sign in with SSO" log the same user
   * back in without a prompt.
   */
  function logout() {
    window.location.assign('/api/auth/logout');
  }

  return (
    <main style={{ fontFamily: 'system-ui', maxWidth: 720, margin: '2rem auto', padding: '0 1rem' }}>
      <h1>HR Portal <span style={{ fontSize: '0.6em', color: '#666' }}>(dummy Next.js client)</span></h1>

      {loading ? (
        <p>…</p>
      ) : !me ? (
        <p>
          <a href="/api/auth/login" style={{ padding: '0.6rem 1.2rem', background: '#1f6feb', color: '#fff', borderRadius: 8, textDecoration: 'none' }}>
            Sign in with SSO
          </a>
        </p>
      ) : (
        <>
          <p>
            signed in as <strong>{me.username ?? me.sub}</strong>{' '}
            <code style={{ fontSize: '0.8em' }}>sid={me.sid?.slice(0, 8)}…</code>{' '}
            <button onClick={() => void logout()} style={{ marginLeft: 8 }}>sign out</button>
          </p>

          <h3>Your claims (from the access token)</h3>
          {me.claims.length === 0 ? (
            <p style={{ color: '#999' }}>none — grant some in the admin console, then hit refresh</p>
          ) : (
            <ul>
              {me.claims.map((c) => (
                <li key={c}>
                  <code>{c}</code>
                </li>
              ))}
            </ul>
          )}

          <h3>Access token (decoded)</h3>
          <p>
            <button onClick={() => void loadToken()}>show decoded access token</button>{' '}
            <small>JOSE header + claims of the session token — decoded server-side, the JWT itself never reaches the browser</small>
          </p>
          {tokenView && (
            <>
              <p style={{ fontSize: '0.85em', color: '#555' }}>
                issued <code>{tokenView.issuedAt ?? '—'}</code> · expires <code>{tokenView.expiresAt ?? '—'}</code>
                {tokenView.secondsLeft !== null && (
                  <> · <strong>{tokenView.secondsLeft}s</strong> left of {tokenView.lifetimeSeconds}s</>
                )}
              </p>
              <p style={{ fontSize: '0.85em', color: '#555' }}>JOSE header:</p>
              <pre style={{ background: '#f4f5f7', padding: '0.75rem', borderRadius: 8, whiteSpace: 'pre-wrap' }}>
                {JSON.stringify(tokenView.header, null, 2)}
              </pre>
              <p style={{ fontSize: '0.85em', color: '#555' }}>claims:</p>
              <pre style={{ background: '#f4f5f7', padding: '0.75rem', borderRadius: 8, whiteSpace: 'pre-wrap' }}>
                {JSON.stringify(tokenView.payload, null, 2)}
              </pre>
            </>
          )}

          <h3>Profile (OIDC UserInfo)</h3>
          <p>
            <button onClick={() => void loadUserinfo()}>fetch GET /oidc/me</button>{' '}
            <small>the call a standard OIDC library makes after code exchange</small>
          </p>
          {userinfoView && (
            <>
              <p style={{ fontSize: '0.85em', color: '#555' }}>
                <code>{userinfoView.endpoint}</code> → <strong>{userinfoView.status}</strong>
                {userinfoView.wwwAuthenticate && (
                  <>{' · '}<code>WWW-Authenticate: {userinfoView.wwwAuthenticate}</code></>
                )}
              </p>
              <pre style={{ background: '#f4f5f7', padding: '0.75rem', borderRadius: 8, whiteSpace: 'pre-wrap' }}>
                {JSON.stringify(userinfoView.body, null, 2)}
              </pre>
            </>
          )}

          <h3>Claim-guarded actions</h3>
          <p>
            <button onClick={() => void tryAction('/api/employees', 'GET /api/employees')}>
              list employees
            </button>{' '}
            <small>needs hr.employees.list</small>
          </p>
          <p>
            <button onClick={() => void tryAction('/api/employees/update', 'POST /api/employees/update')}>
              update employee
            </button>{' '}
            <small>needs hr.employees.update</small>
          </p>
          <p>
            <button onClick={() => void refresh()}>↻ refresh token (claims sync)</button>
          </p>

          <h3>Service catalog</h3>
          <p>
            <button onClick={() => void publishCatalog()}>publish claim catalog to the IdP</button>{' '}
            <small>declares hr.employees.list / hr.employees.update over the broker (was seed data) — grants for undeclared keys are refused</small>
          </p>

          {result && <pre style={{ background: '#f4f5f7', padding: '0.75rem', borderRadius: 8, whiteSpace: 'pre-wrap' }}>{result}</pre>}
          {catalogResult && <pre style={{ background: '#f4f5f7', padding: '0.75rem', borderRadius: 8, whiteSpace: 'pre-wrap' }}>{catalogResult}</pre>}
        </>
      )}
    </main>
  );
}
