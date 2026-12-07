import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useAuth } from './AuthContext.js';
import { api, setBearer, setUnauthorizedHandler } from '../api/client.js';

/**
 * Regression cover for the "missing bearer token" first-load bug:
 * the console used to restore an expired token from localStorage, render
 * the guarded pages, then send requests with no Authorization header.
 * A stored token must only unlock the console when it is still valid, and
 * a 401 on an authenticated request must drop the session immediately.
 */

/** Build an unsigned JWT-shaped string — only the payload is ever read. */
function makeToken(payload: Record<string, unknown>): string {
  const b64url = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64url({ alg: 'ES256' })}.${b64url(payload)}.signature`;
}

/** Minimal fetch Response — jsdom does not ship one. */
function fakeResponse(status: number, body: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    statusText: '',
    text: async () => JSON.stringify(body),
  };
}

const NOW = Math.floor(Date.now() / 1000);

function Harness() {
  const { token, sub, claims, logout } = useAuth();
  return (
    <div>
      <p data-testid="token">{token ?? 'no-token'}</p>
      <p data-testid="sub">{sub ?? 'no-sub'}</p>
      <p data-testid="claims">{claims.join(',') || 'no-claims'}</p>
      <button onClick={() => void api.users().catch(() => {})}>load users</button>
      <button onClick={logout}>logout</button>
    </div>
  );
}

function renderHarness() {
  return render(
    <AuthProvider>
      <Harness />
    </AuthProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('AuthProvider', () => {
  it('ignores an EXPIRED stored token and stays signed out', () => {
    localStorage.setItem(
      'idp-admin.token',
      makeToken({ sub: 'admin', claims: ['idp.admin'], exp: NOW - 60 }),
    );

    renderHarness();

    expect(screen.getByTestId('token')).toHaveTextContent('no-token');
    // the dead token must also be evicted, not left to be re-read
    expect(localStorage.getItem('idp-admin.token')).toBeNull();
  });

  it('restores a still-valid token', () => {
    localStorage.setItem(
      'idp-admin.token',
      makeToken({ sub: 'admin', claims: ['idp.admin.users'], exp: NOW + 600 }),
    );

    renderHarness();

    expect(screen.getByTestId('token')).not.toHaveTextContent('no-token');
    expect(screen.getByTestId('sub')).toHaveTextContent('admin');
    expect(screen.getByTestId('claims')).toHaveTextContent('idp.admin.users');
  });

  it('drops the session when an authenticated request is rejected with 401', async () => {
    localStorage.setItem(
      'idp-admin.token',
      makeToken({ sub: 'admin', claims: ['idp.admin'], exp: NOW + 600 }),
    );
    const fetchMock = vi.fn().mockResolvedValue(fakeResponse(401, { message: 'session revoked' }));
    vi.stubGlobal('fetch', fetchMock);

    renderHarness();
    expect(screen.getByTestId('token')).not.toHaveTextContent('no-token');

    await userEvent.click(screen.getByText('load users'));

    // the request carried the bearer...
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toMatch(/^Bearer /);

    // ...and its 401 logged the console out on the spot
    await waitFor(() => expect(screen.getByTestId('token')).toHaveTextContent('no-token'));
    expect(localStorage.getItem('idp-admin.token')).toBeNull();
  });
});

describe('request() 401 handling', () => {
  it('only treats a 401 as a lost session when the request carried a bearer', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);

    // anonymous 401 (e.g. bad credentials on the login form)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse(401, { message: 'invalid credentials' })));
    await expect(api.adminLogin('admin', 'wrong')).rejects.toThrow('invalid credentials');
    expect(onUnauthorized).not.toHaveBeenCalled();

    // authenticated 401 — the token is dead, the console must log out
    setBearer('a-token');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse(401, { message: 'session revoked' })));
    await expect(api.users()).rejects.toThrow('session revoked');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('idp-admin.token')).toBeNull();

    setUnauthorizedHandler(null);
    setBearer(null);
  });
});
