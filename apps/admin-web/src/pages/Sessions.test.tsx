import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Mock the API module — pages import { api } from '../api/client.js'.
const apiMock = vi.hoisted(() => ({
  users: vi.fn(),
  onlineSessions: vi.fn(),
  revokeSession: vi.fn(),
  revokeAllSessions: vi.fn(),
  securityEvents: vi.fn(),
  groupRules: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { SessionsPage } from './Sessions.js';
import { ToastProvider } from '../components/Toasts.js';
import type { OnlineUserGroup } from '../api/client.js';

function group(over: Partial<OnlineUserGroup> = {}): OnlineUserGroup {
  return {
    userId: 'user-1',
    username: 'jdoe',
    displayName: null,
    sessionCount: 1,
    lastActivityAt: null,
    sessions: [
      {
        id: 'sess-aaaa-bbbb',
        userId: 'user-1',
        status: 'active',
        ip: '10.0.0.5',
        device: { browser: 'Chrome', os: 'Windows' },
        userAgent: null,
        clientIds: ['billing-portal'],
        createdAt: '2026-11-30T10:00:00Z',
        expiresAt: '2026-12-07T10:00:00Z',
        lastRefreshAt: null,
        revokedAt: null,
        revokedBy: null,
      },
    ],
    ...over,
  };
}

describe('SessionsPage', () => {
  it('renders the users table; selecting a user reveals their sessions', async () => {
    apiMock.onlineSessions.mockResolvedValue([group()]);
    render(
      <ToastProvider>
        <SessionsPage />
      </ToastProvider>,
    );

    // Level 1: the user row (with session count), not yet the session detail.
    expect(await screen.findByText('jdoe')).toBeInTheDocument();
    expect(screen.getByText(/1 session/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /revoke all access/i })).toBeInTheDocument();

    // Level 2: click the user row → their sessions open in a modal dialog.
    await userEvent.click(screen.getByText('jdoe'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('10.0.0.5')).toBeInTheDocument();
    expect(within(dialog).getByText('billing-portal')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
  });

  it('closes the sessions modal on Escape', async () => {
    apiMock.onlineSessions.mockResolvedValue([group()]);
    render(
      <ToastProvider>
        <SessionsPage />
      </ToastProvider>,
    );
    await screen.findByText('jdoe');
    await userEvent.click(screen.getByText('jdoe'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('revokes a single session and reports the deny-list consequence', async () => {
    apiMock.onlineSessions.mockResolvedValue([group()]);
    apiMock.revokeSession.mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <SessionsPage />
      </ToastProvider>,
    );
    await screen.findByText('jdoe');
    await userEvent.click(screen.getByText('jdoe'));

    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(apiMock.revokeSession).toHaveBeenCalledWith('sess-aaaa-bbbb'));
    expect(await screen.findByRole('status')).toHaveTextContent(/deny-list written/);
  });

  it('revoke all access: asks for confirmation and sweeps the family on confirm', async () => {
    apiMock.onlineSessions.mockResolvedValue([
      group({ userId: 'user-1', sessionCount: 3, sessions: [] }),
    ]);
    apiMock.revokeAllSessions.mockResolvedValue(undefined);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(
      <ToastProvider>
        <SessionsPage />
      </ToastProvider>,
    );
    await screen.findByText('jdoe');

    await userEvent.click(screen.getAllByRole('button', { name: /revoke all access/i })[0]);
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('jdoe'));
    await waitFor(() => expect(apiMock.revokeAllSessions).toHaveBeenCalledWith('user-1'));
    expect(await screen.findByRole('status')).toHaveTextContent(/all 3 session\(s\) revoked/);
  });

  it('revoke all access: a cancelled confirm sends nothing', async () => {
    apiMock.onlineSessions.mockResolvedValue([group()]);
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    render(
      <ToastProvider>
        <SessionsPage />
      </ToastProvider>,
    );
    await screen.findByText('jdoe');

    await userEvent.click(screen.getAllByRole('button', { name: /revoke all access/i })[0]);
    expect(apiMock.revokeAllSessions).not.toHaveBeenCalled();
  });

  it('shows the API error message when a revoke fails', async () => {
    apiMock.onlineSessions.mockResolvedValue([group()]);
    apiMock.revokeSession.mockRejectedValue(new Error('revocation refused'));
    render(
      <ToastProvider>
        <SessionsPage />
      </ToastProvider>,
    );
    await screen.findByText('jdoe');
    await userEvent.click(screen.getByText('jdoe'));

    await userEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('revocation refused');
  });
});
