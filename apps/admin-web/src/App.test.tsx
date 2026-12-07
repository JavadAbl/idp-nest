import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext.js';
import { ToastProvider } from './components/Toasts.js';
import { App } from './App.js';

/**
 * Routing guard: signed out always means the login form. (The OIDC /callback
 * route was removed with SSO login — the env admin is the only login.)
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

  it('/callback (removed SSO route) falls back to the login form', () => {
    renderAt('/callback');
    expect(screen.getByRole('heading', { name: /IdP Admin Console/i })).toBeInTheDocument();
  });
});
