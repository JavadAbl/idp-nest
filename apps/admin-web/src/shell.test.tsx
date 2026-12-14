import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext.js';
import { ToastProvider } from './components/Toasts.js';
import { App } from './App.js';

/**
 * Shell structure after the Topbar removal: no breadcrumb row above
 * the page header, no account row in the main area — the sidebar owns
 * identity + sign-out + the theme toggle. Signed-in session is faked
 * the same way AuthContext.test.tsx does (stored JWT under
 * 'idp-admin.token'); every console API returns an empty list so the
 * page renders without a backend.
 *
 * Sidebar assertions query the DOM, not the a11y tree: in jsdom the
 * viewport is below lg, so the permanent drawer is display:none and
 * the temporary drawer is closed — both sidebars are aria-hidden and
 * invisible to role queries. The hamburger (in the always-visible
 * main area) is asserted through roles.
 */

const NOW = Math.floor(Date.now() / 1000);

function makeToken(payload: Record<string, unknown>): string {
  const b64url = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64url({ alg: 'ES256' })}.${b64url(payload)}.signature`;
}

vi.mock('./api/client.js', () => {
  const list = () => Promise.resolve({ totalCount: 0, items: [] });
  const never = () => new Promise(() => undefined);
  return {
    api: new Proxy({}, {
      get: (_t: unknown, prop: string) => {
        if (typeof prop !== 'string') return undefined;
        if (['users', 'clients', 'scopes', 'bundles', 'sessions'].includes(prop)) {
          return { get: list, create: never, remove: never };
        }
        if (prop === 'dashboard') return { get: () => Promise.resolve({}) };
        return () => never();
      },
    }),
    setBearer: vi.fn(),
    setUnauthorizedHandler: vi.fn(),
    authFetch: undefined,
  };
});

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/users']}>
      <AuthProvider>
        <ToastProvider>
          <App />
        </ToastProvider>
      </AuthProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(
    'idp-admin.token',
    makeToken({ sub: 'idp-admin', claims: ['idp.admin'], exp: NOW + 600 }),
  );
  vi.unstubAllGlobals();
});

describe('console shell without Topbar', () => {
  it('renders the page header with no breadcrumb row above it', () => {
    renderShell();
    // page name header exists (Users page)
    expect(screen.getByRole('heading', { name: 'Users', level: 2 })).toBeInTheDocument();
    // the old Topbar contents are gone from the DOM
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).not.toBeInTheDocument();
    expect(document.querySelector('.topbar')).toBeNull();
  });

  it('keeps sidebar identity, sign-out and the theme toggle in the DOM', () => {
    const { container } = renderShell();
    // both drawers (permanent + temporary, keepMounted) mount the sidebar
    expect(container.querySelectorAll('.sidebar').length).toBeGreaterThan(0);
    const sidebar = container.querySelector('.sidebar')!;
    expect(sidebar.textContent).toContain('IdP Admin');
    expect(sidebar.textContent).toContain('idp-admin'); // identity, ex-Topbar
    // sign-out button + theme toggle live in the sidebar now
    const buttons = [...sidebar.querySelectorAll('button')];
    expect(buttons.some((b) => /sign out/i.test(b.textContent ?? ''))).toBe(true);
    expect(buttons.some((b) => /switch to (light|dark) mode/i.test(b.getAttribute('aria-label') ?? ''))).toBe(true);
  });

  it('shows the mobile hamburger in the always-visible main area', () => {
    renderShell();
    expect(screen.getByRole('button', { name: 'open navigation' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).not.toBeInTheDocument();
  });
});
