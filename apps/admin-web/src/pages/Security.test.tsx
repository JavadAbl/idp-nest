import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  securityEvents: vi.fn(),
  groupRules: vi.fn(),
  createGroupRule: vi.fn(),
  deleteGroupRule: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { SecurityPage } from './Security.js';
import { ToastProvider } from '../components/Toasts.js';
import type { SecurityEvent } from '../api/client.js';

function ev(id: string, type: string, over: Partial<SecurityEvent> = {}): SecurityEvent {
  return {
    id,
    type,
    userId: 'user-1',
    username: null,
    ip: null,
    detail: '{}',
    createdAt: '2026-11-30T10:00:00Z',
    ...over,
  };
}

const EVENTS: SecurityEvent[] = [
  ev('e1', 'login_succeeded'),
  ev('e2', 'login_locked', { userId: 'user-2' }),
  ev('e3', 'token_family_revoked', { userId: 'user-3' }),
  ev('e4', 'backchannel_logout', { userId: 'user-4' }),
  ev('e5', 'session_revoked', { userId: 'user-2' }),
];

describe('SecurityPage', () => {
  it('renders the audit stream and derives the type filter from the data', async () => {
    apiMock.securityEvents.mockResolvedValue(EVENTS);
    apiMock.groupRules.mockResolvedValue([]);
    render(
      <ToastProvider>
        <SecurityPage />
      </ToastProvider>,
    );

    // MUI Select opens a listbox popup; options live there, not inside the
    // closed control (docs/16 §4 ledger #1).
    await screen.findByLabelText('filter by event type');
    await userEvent.click(screen.getByLabelText('filter by event type'));
    const listbox = await screen.findByRole('listbox');
    const options = within(listbox).getAllByRole('option').map((o) => o.textContent);
    // 'all' first, then every distinct type the API emitted — the filter
    // can never drift from what the IdP actually publishes.
    expect(options[0]).toBe('all types');
    expect(options).toEqual(['all types', 'backchannel_logout', 'login_locked', 'login_succeeded', 'session_revoked', 'token_family_revoked']);
    await userEvent.keyboard('{Escape}'); // close the popup
    expect(screen.getByRole('cell', { name: 'login_succeeded' })).toBeInTheDocument(); // table row
  });

  it('alert rows get the alert style and the heading counts them', async () => {
    apiMock.securityEvents.mockResolvedValue(EVENTS);
    apiMock.groupRules.mockResolvedValue([]);
    render(
      <ToastProvider>
        <SecurityPage />
      </ToastProvider>,
    );
    await screen.findAllByText('login_succeeded');

    const alerts = screen.getAllByRole('row').filter((r) => r.className.includes('alert-row'));
    expect(alerts).toHaveLength(3); // locked + family_revoked + backchannel
    expect(screen.getByText(/⚠ 3 alerts in view/)).toBeInTheDocument();
  });

  it('type filter narrows the table', async () => {
    apiMock.securityEvents.mockResolvedValue(EVENTS);
    apiMock.groupRules.mockResolvedValue([]);
    render(
      <ToastProvider>
        <SecurityPage />
      </ToastProvider>,
    );
    await screen.findAllByText('login_succeeded');

    await userEvent.click(screen.getByLabelText('filter by event type'));
    await userEvent.click(await screen.findByRole('option', { name: 'login_locked' }));
    // the select options stay static (derived from all events); the TABLE narrows
    const rows = screen.getAllByRole('row').filter((r) => r.querySelector('code')?.textContent === 'login_locked');
    expect(rows).toHaveLength(1);
    expect(screen.queryByRole('row', { name: /login_succeeded/ })).not.toBeInTheDocument();
  });

  it('user filter narrows the table and clear resets both filters', async () => {
    apiMock.securityEvents.mockResolvedValue(EVENTS);
    apiMock.groupRules.mockResolvedValue([]);
    render(
      <ToastProvider>
        <SecurityPage />
      </ToastProvider>,
    );
    await screen.findAllByText('login_succeeded');

    await userEvent.type(screen.getByLabelText('filter by user id'), 'user-2');
    const rows = screen.getAllByRole('row').filter((r) => ['login_locked', 'session_revoked'].includes(r.querySelector('code')?.textContent ?? ''));
    expect(rows).toHaveLength(2); // both user-2 events
    expect(screen.queryByRole('row', { name: /login_succeeded/ })).not.toBeInTheDocument(); // user-1's

    await userEvent.click(screen.getByRole('button', { name: 'clear' }));
    expect(screen.getAllByText('login_succeeded').length).toBeGreaterThanOrEqual(1); // option + restored row
  });

  it('empty state distinguishes "no events" from "no matches"', async () => {
    apiMock.securityEvents.mockResolvedValue(EVENTS);
    apiMock.groupRules.mockResolvedValue([]);
    render(
      <ToastProvider>
        <SecurityPage />
      </ToastProvider>,
    );
    await screen.findAllByText('login_succeeded');

    await userEvent.click(screen.getByLabelText('filter by event type'));
    await userEvent.click(await screen.findByRole('option', { name: 'login_locked' }));
    await userEvent.type(screen.getByLabelText('filter by user id'), 'user-99');
    expect(screen.getByText('no events match the filters')).toBeInTheDocument();
  });

  it('group rules CRUD: create calls the API, remove calls the API', async () => {
    apiMock.securityEvents.mockResolvedValue([]);
    apiMock.groupRules.mockResolvedValue([
      { id: 'r1', groupName: 'IT-Admins', claimKey: 'inventory.products.list', approvedBy: 'admin', createdAt: '2026-11-30T10:00:00Z' },
    ]);
    apiMock.createGroupRule.mockResolvedValue(undefined);
    apiMock.deleteGroupRule.mockResolvedValue(undefined);
    render(
      <ToastProvider>
        <SecurityPage />
      </ToastProvider>,
    );
    await screen.findByText('IT-Admins');

    await userEvent.click(screen.getByRole('button', { name: 'remove' }));
    await waitFor(() => expect(apiMock.deleteGroupRule).toHaveBeenCalledWith('r1'));

    await userEvent.type(screen.getByPlaceholderText(/AD group/), 'HR-Users');
    await userEvent.type(screen.getByPlaceholderText(/claim,/), 'inventory.reports.view');
    await userEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    await waitFor(() => expect(apiMock.createGroupRule).toHaveBeenCalledWith('HR-Users', 'inventory.reports.view'));
  });
});

