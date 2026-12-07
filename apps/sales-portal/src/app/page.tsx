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

export default function Home() {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [result, setResult] = useState<string | null>(null);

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
      <h1>Sales Portal <span style={{ fontSize: '0.6em', color: '#666' }}>(dummy Next.js client — hr-portal clone)</span></h1>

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

          <h3>Claim-guarded actions</h3>
          <p>
            <button onClick={() => void tryAction('/api/deals', 'GET /api/deals')}>
              list deals
            </button>{' '}
            <small>needs sales.deals.list</small>
          </p>
          <p>
            <button onClick={() => void tryAction('/api/deals/update', 'POST /api/deals/update')}>
              update deal
            </button>{' '}
            <small>needs sales.deals.update</small>
          </p>
          <p>
            <button onClick={() => void tryAction('/api/deals/close', 'POST /api/deals/close')}>
              close deal
            </button>{' '}
            <small>needs sales.deals.close</small>
          </p>
          <p>
            <button onClick={() => void refresh()}>↻ refresh token (claims sync)</button>
          </p>

          {result && <pre style={{ background: '#f4f5f7', padding: '0.75rem', borderRadius: 8, whiteSpace: 'pre-wrap' }}>{result}</pre>}
        </>
      )}
    </main>
  );
}
