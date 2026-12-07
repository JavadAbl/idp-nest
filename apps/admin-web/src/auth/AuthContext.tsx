import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, setBearer, setUnauthorizedHandler } from '../api/client.js';

/**
 * Auth context: holds the admin token + decoded claims (no crypto — the
 * IdP's AdminGuard is the verifier, the UI just reads the payload for
 * display). Dev mode logs in via /auth/dev-admin-token; production will
 * swap devLogin for the OIDC authorization-code flow — the shape stays.
 */

interface AuthState {
  token: string | null;
  sub: string | null;
  claims: string[];
  login: (username: string, password: string) => Promise<void>;
  loginWithToken: (token: string) => void;
  logout: () => void;
}

const AuthCtx = createContext<AuthState | null>(null);

const TOKEN_KEY = 'idp-admin.token';

interface DecodedToken {
  sub: string | null;
  claims: string[];
  /** epoch seconds; null when the payload carries no/!numeric exp */
  exp: number | null;
}

function decodeClaims(token: string): DecodedToken {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub?: string;
      claims?: string[];
      exp?: number;
    };
    return {
      sub: payload.sub ?? null,
      claims: payload.claims ?? [],
      exp: typeof payload.exp === 'number' ? payload.exp : null,
    };
  } catch {
    return { sub: null, claims: [], exp: null };
  }
}

/** True when the token is already past (or within 5s of) its exp. */
function isExpired(decoded: DecodedToken): boolean {
  return decoded.exp !== null && decoded.exp * 1000 <= Date.now() + 5_000;
}

/**
 * Read the stored token once, synchronously, at first render.
 *
 * This has to be synchronous rather than an effect: React runs CHILD effects
 * before PARENT effects, so a restore inside AuthProvider's useEffect would
 * let a page's own effect fire its first fetch while the API client still
 * had no bearer — the AdminGuard answers that with 'missing bearer token'.
 * It also lets App render the console (or the login form) correctly on the
 * very first paint instead of flashing the wrong one.
 *
 * An expired token is discarded BEFORE it can be used: the dev token lives
 * 30 minutes, and restoring a dead one painted the console, failed the first
 * request with 401 and left the user staring at an error rather than at the
 * login form.
 */
function restoreToken(): { token: string; decoded: DecodedToken } | null {
  const stored = localStorage.getItem(TOKEN_KEY);
  if (!stored) return null;
  const decoded = decodeClaims(stored);
  if (isExpired(decoded)) {
    localStorage.removeItem(TOKEN_KEY);
    setBearer(null);
    return null;
  }
  setBearer(stored);
  return { token: stored, decoded };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // Lazy initialisers: one synchronous read seeds module state (bearer) and
  // React state together, so they cannot disagree.
  const [initial] = useState(restoreToken);
  const [token, setToken] = useState<string | null>(initial?.token ?? null);
  const [identity, setIdentity] = useState<{ sub: string | null; claims: string[] }>({
    sub: initial?.decoded.sub ?? null,
    claims: initial?.decoded.claims ?? [],
  });

  const loginWithToken = useCallback((t: string) => {
    setBearer(t); // the OIDC callback exchanges the code, then hands the token here
    setToken(t);
    setIdentity(decodeClaims(t));
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const { token: t } = await api.devLogin(username, password);
    setBearer(t);
    setToken(t);
    setIdentity(decodeClaims(t));
  }, []);

  const logout = useCallback(() => {
    setBearer(null);
    setToken(null);
    setIdentity({ sub: null, claims: [] });
  }, []);

  // A 401 on a request that DID carry a bearer means the IdP no longer
  // accepts this token (expired / session revoked). The API client clears
  // storage; this makes the console drop to the login page on the same load
  // instead of issuing further header-less requests ('missing bearer token').
  useEffect(() => {
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  const value = useMemo(
    () => ({ token, sub: identity.sub, claims: identity.claims, login, loginWithToken, logout }),
    [token, identity, login, loginWithToken, logout],
  );

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
