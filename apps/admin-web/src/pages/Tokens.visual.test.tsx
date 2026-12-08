/**
 * Visual verification of the Tokens page: render it with real markup (RTL,
 * jsdom) and assert the structural pieces a screenshot would show —
 * form cards, three duration inputs, buttons, override-state text.
 * (A full browser screenshot needs a live IdP + Redis; the sandbox has no
 * redis binary, so this DOM-level check is the visual gate instead.)
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  tokenSettings: vi.fn(),
  updateTokenSettings: vi.fn(),
  resetTokenSettings: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { TokensPage } from './Tokens.js';
import { ToastProvider } from '../components/Toasts.js';

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.tokenSettings.mockResolvedValue({
    accessTtl: 900,
    refreshTtl: 172800, // 2d refresh
    sessionTtl: 86400, // 1d session (must be ≤ refresh)
    source: 'db',
    updatedAt: '2026-12-08T09:00:00.000Z',
    updatedBy: 'admin-api',
  });
});

describe('Tokens page visual structure', () => {
  it('renders two cards with all controls in the right places', async () => {
    render(
      <ToastProvider>
        <TokensPage />
      </ToastProvider>,
    );

    // heading + two cards
    expect(screen.getByRole('heading', { name: 'Tokens', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Token lifetimes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What these affect' })).toBeInTheDocument();

    // three duration inputs, pre-filled from the override (900s = 15m etc.)
    expect(await screen.findByLabelText('access token duration in minutes')).toHaveValue(15);
    expect(screen.getByLabelText('refresh token duration in hours')).toHaveValue(48);
    expect(screen.getByLabelText('session duration in days')).toHaveValue(1);

    // helper text shows the humanized current values (multi-node → function matcher)
    const helpText = () => document.querySelector('section')?.textContent ?? '';
    expect(helpText()).toContain('15m now, min 1m');
    expect(helpText()).toContain('2d now, min 1h');

    // actions + override provenance
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Back to .env defaults' })).toBeEnabled();
    expect(screen.getByText(/console override active/)).toBeInTheDocument();

    // explainer list
    const explainer = screen.getByRole('heading', { name: 'What these affect' }).closest('div');
    expect(within(explainer as HTMLElement).getByText(/Access token/)).toBeInTheDocument();
    expect(within(explainer as HTMLElement).getByText(/Refresh token/)).toBeInTheDocument();
    expect(within(explainer as HTMLElement).getByText(/SSO session/)).toBeInTheDocument();
  });

  it('saving a new value reloads and re-renders with the new state', async () => {
    apiMock.updateTokenSettings.mockResolvedValue({
      accessTtl: 3600,
      refreshTtl: 172800,
      sessionTtl: 86400,
      source: 'db',
      updatedAt: '2026-12-08T09:05:00.000Z',
      updatedBy: 'admin-api',
    });
    render(
      <ToastProvider>
        <TokensPage />
      </ToastProvider>,
    );
    const access = await screen.findByLabelText('access token duration in minutes');
    await userEvent.clear(access);
    await userEvent.type(access, '60');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    // 60 min → the input snaps back to the canonical "60" and the helper shows 1h
    expect(await screen.findByLabelText('access token duration in minutes')).toHaveValue(60);
    expect((document.querySelector('section')?.textContent ?? '')).toContain('1h now, min 1m');
  });
});
