import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, restoreBearer, setBearer } from '../api/client.js';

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

function decodeClaims(token: string): { sub: string | null; claims: string[] } {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub?: string;
      claims?: string[];
    };
    return { sub: payload.sub ?? null, claims: payload.claims ?? [] };
  } catch {
    return { sub: null, claims: [] };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [identity, setIdentity] = useState<{ sub: string | null; claims: string[] }>({ sub: null, claims: [] });

  useEffect(() => {
    const restored = restoreBearer();
    if (restored) {
      setToken(restored);
      setIdentity(decodeClaims(restored));
    }
  }, []);

  const loginWithToken = useCallback((t: string) => {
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

  return (
      <AuthCtx.Provider value={{ token, sub: identity.sub, claims: identity.claims, login, loginWithToken, logout }}>
      {children}
    </AuthCtx.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthCtx);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
