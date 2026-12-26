import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  logoutSettings: vi.fn(),
  updateLogoutSettings: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { LogoutPage } from './Logout.js';
import { ToastProvider } from '../components/Toasts.js';

const DEFAULT_SETTINGS = {
  mode: 'all-apps' as const,
  source: 'env' as const,
  updatedAt: null,
  updatedBy: null,
};

function renderPage() {
  return render(
    <ToastProvider>
      <LogoutPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.logoutSettings.mockResolvedValue(DEFAULT_SETTINGS);
});

describe('LogoutPage', () => {
  it('loads the effective mode and shows the built-in default state', async () => {
    renderPage();
    expect(await screen.findByRole('radio', { name: /Sign out of all apps/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Ask the user/ })).not.toBeChecked();
    expect(screen.getByText(/built-in default in effect \(all-apps\)/)).toBeInTheDocument();
  });

  it('save is disabled until the mode changes, then persists choice', async () => {
    apiMock.updateLogoutSettings.mockResolvedValue({
      mode: 'choice',
      source: 'db',
      updatedAt: '2026-12-26T10:00:00.000Z',
      updatedBy: 'admin-api',
    });
    renderPage();
    await screen.findByRole('radio', { name: /Sign out of all apps/ });
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();

    await userEvent.click(screen.getByRole('radio', { name: /Ask the user/ }));
    expect(save).toBeEnabled();
    await userEvent.click(save);

    await waitFor(() => expect(apiMock.updateLogoutSettings).toHaveBeenCalledWith({ mode: 'choice' }));
    expect(await screen.findByText(/console override active/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Ask the user/ })).toBeChecked();
  });

  it('shows an error when the API rejects the save', async () => {
    apiMock.updateLogoutSettings.mockRejectedValue(new Error('unsupported logout mode: nope'));
    renderPage();
    await screen.findByRole('radio', { name: /Sign out of all apps/ });
    await userEvent.click(screen.getByRole('radio', { name: /Ask the user/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/unsupported logout mode/);
  });
});
