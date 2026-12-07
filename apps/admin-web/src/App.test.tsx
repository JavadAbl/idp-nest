import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext.js';
import { ToastProvider } from './components/Toasts.js';
import { App } from './App.js';

/**
 * Routing guard: signed out means the login form — EXCEPT on /callback,
 * where the OIDC redirect lands. Gating /callback behind a token swallowed
 * the authorization code and broke SSO sign-in.
 */

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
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
  vi.unstubAllGlobals();
});

describe('App routing while signed out', () => {
  it('shows the login form at the root', () => {
    renderAt('/');
    expect(screen.getByRole('heading', { name: /IdP Admin Console/i })).toBeInTheDocument();
  });

  it('deep links to a console page land on the login form, not a blank page', () => {
    renderAt('/users');
    expect(screen.getByRole('heading', { name: /IdP Admin Console/i })).toBeInTheDocument();
  });

  it('renders the OIDC callback so the code is not lost', () => {
    renderAt('/callback');
    // no code in this URL → the callback reports it instead of signing in
    expect(screen.getByRole('heading', { name: /Signing in/i })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/missing code\/verifier/i);
  });
});
