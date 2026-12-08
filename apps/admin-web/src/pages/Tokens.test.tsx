import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  tokenSettings: vi.fn(),
  updateTokenSettings: vi.fn(),
  resetTokenSettings: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { TokensPage } from './Tokens.js';
import { ToastProvider } from '../components/Toasts.js';

/** Env-boot defaults the API would return before any console override. */
const ENV_DEFAULTS = {
  accessTtl: 600,
  refreshTtl: 14 * 24 * 3600,
  sessionTtl: 7 * 24 * 3600,
  source: 'env' as const,
  updatedAt: null,
  updatedBy: null,
};

function renderPage() {
  return render(
    <ToastProvider>
      <TokensPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.tokenSettings.mockResolvedValue(ENV_DEFAULTS);
});

describe('TokensPage', () => {
  it('loads and shows the effective settings with env defaults', async () => {
    renderPage();
    expect(await screen.findByLabelText('access token duration in minutes')).toHaveValue(10);
    expect(screen.getByLabelText('refresh token duration in hours')).toHaveValue(336);
    expect(screen.getByLabelText('session duration in days')).toHaveValue(7);
    expect(screen.getByText(/\.env boot defaults in effect/)).toBeInTheDocument();
  });

  it('saves durations and shows the override state', async () => {
    apiMock.updateTokenSettings.mockResolvedValue({
      accessTtl: 1800,
      refreshTtl: 24 * 3600,
      sessionTtl: 2 * 24 * 3600,
      source: 'db',
      updatedAt: '2026-12-08T10:00:00.000Z',
      updatedBy: 'admin-api',
    });
    renderPage();
    const access = await screen.findByLabelText('access token duration in minutes');
    await userEvent.clear(access);
    await userEvent.type(access, '30');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiMock.updateTokenSettings).toHaveBeenCalledWith({ accessTtl: 1800, refreshTtl: 1209600, sessionTtl: 604800 }),
    );
    expect(await screen.findByText(/console override active/)).toBeInTheDocument();
  });

  it('rejects a refresh token shorter than the access token', async () => {
    renderPage();
    // access 3h > refresh 1h → refresh would die before the access token
    const access = await screen.findByLabelText('access token duration in minutes');
    await userEvent.clear(access);
    await userEvent.type(access, '180');
    const refresh = screen.getByLabelText('refresh token duration in hours');
    await userEvent.clear(refresh);
    await userEvent.type(refresh, '1');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/refresh token should outlive the access token/);
    expect(apiMock.updateTokenSettings).not.toHaveBeenCalled();
  });

  it('blocks the below-minimum access duration client-side', async () => {
    renderPage();
    const access = await screen.findByLabelText('access token duration in minutes');
    await userEvent.clear(access);
    await userEvent.type(access, '0.2'); // 12s < 60s minimum
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 1 minute/);
    expect(apiMock.updateTokenSettings).not.toHaveBeenCalled();
  });

  it('reset button disabled while env defaults are in effect, enabled on override', async () => {
    apiMock.tokenSettings.mockResolvedValue({ ...ENV_DEFAULTS, source: 'db', updatedAt: '2026-12-08T10:00:00.000Z', updatedBy: 'admin-api' });
    renderPage();
    const reset = await screen.findByRole('button', { name: 'Back to .env defaults' });
    expect(reset).toBeEnabled();
  });

  it('reset drops overrides and reloads env values', async () => {
    apiMock.tokenSettings
      .mockResolvedValueOnce({ ...ENV_DEFAULTS, source: 'db', updatedAt: '2026-12-08T10:00:00.000Z', updatedBy: 'admin-api' })
      .mockResolvedValueOnce(ENV_DEFAULTS);
    apiMock.resetTokenSettings.mockResolvedValue(undefined);
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Back to .env defaults' }));
    await waitFor(() => expect(apiMock.resetTokenSettings).toHaveBeenCalled());
    expect(await screen.findByText(/\.env boot defaults in effect/)).toBeInTheDocument();
  });
});
