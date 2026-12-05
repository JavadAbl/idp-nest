import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, setBearer } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.js';

/**
 * OIDC callback (authorization-code + PKCE, confidential client):
 * /oidc/auth redirected back with ?code=…; the verifier and the exact
 * redirect_uri were stashed in sessionStorage by startOidcLogin() before
 * the redirect. The exchange goes through POST /api/auth/exchange — the
 * client secret never reaches the browser.
 */
export function OidcCallbackPage() {
  const { loginWithToken } = useAuth();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const tried = useRef(false);

  useEffect(() => {
    if (tried.current) return; // React 18 double-effect guard
    tried.current = true;

    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const stateError = params.get('error');
    const verifier = sessionStorage.getItem('oidc.verifier');
    const redirectUri = sessionStorage.getItem('oidc.redirectUri');

    if (stateError) {
      setError(`IdP rejected the login: ${stateError}`);
      return;
    }
    if (!code || !verifier || !redirectUri) {
      setError('missing code/verifier — restart the login');
      return;
    }

    const idp = idpOrigin();
    api
      .exchangeCode(code, verifier, redirectUri, `${idp}/rs/idp`)
      .then(async ({ accessToken }) => {
        sessionStorage.removeItem('oidc.verifier');
        sessionStorage.removeItem('oidc.redirectUri');
        setBearer(accessToken);
        await loginWithToken(accessToken);
        navigate('/users');
      })
      .catch((err) => setError((err as Error).message));
  }, [loginWithToken, navigate]);

  return (
    <div className="min-h-screen grid place-items-center bg-neutral">
      <div className="card w-90 max-w-[90vw] bg-base-100 shadow-xl">
        <div className="card-body gap-4">
          <h1 className="card-title text-xl">
            Signing in…
            {!error && <span className="loading loading-spinner loading-sm" />}
          </h1>
          {error ? (
            <>
              <p className="error" role="alert">{error}</p>
              <button className="btn btn-primary" onClick={() => navigate('/')}>back to login</button>
            </>
          ) : (
            <p className="hint">completing the OIDC code exchange</p>
          )}
        </div>
      </div>
    </div>
  );
}

/** The IdP's external origin. Behind the edge proxy (docker-compose) the
 *  app is served same-origin as the IdP, so the default is simply this
 *  origin — only split deployments set VITE_IDP_ISSUER. (The old fallback
 *  rewrote the port to :3000, which broke edge deployments on 443.) */
function idpOrigin(): string {
  return import.meta.env.VITE_IDP_ISSUER ?? window.location.origin;
}

/** Kick off the code flow: authorize → login interaction → back to /callback. */
export function startOidcLogin(): void {
  const idp = idpOrigin();
  const redirectUri = `${window.location.origin}/callback`;

  // PKCE pair (S256)
  const verifier = crypto.getRandomValues(new Uint8Array(48)).reduce(
    (acc, b) => acc + b.toString(16).padStart(2, '0'),
    '',
  );
  crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(verifier))
    .then((digest) => {
      const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');

      sessionStorage.setItem('oidc.verifier', verifier);
      sessionStorage.setItem('oidc.redirectUri', redirectUri);

      const params = new URLSearchParams({
        client_id: import.meta.env.VITE_OIDC_CLIENT_ID ?? 'admin-console',
        response_type: 'code',
        scope: 'openid profile email',
        redirect_uri: redirectUri,
        resource: `${idp}/rs/idp`, // idp namespace → idp.admin.* claims in the token
        code_challenge: challenge,
        code_challenge_method: 'S256',
        nonce: crypto.getRandomValues(new Uint8Array(16)).join(''),
      });
      window.location.assign(`${idp}/oidc/auth?${params}`);
    })
    .catch(() => {
      // No WebCrypto (ancient browser / non-secure context) — fall back to
      // the dev login instead of half-broken PKCE.
      window.location.assign('/');
    });
}
