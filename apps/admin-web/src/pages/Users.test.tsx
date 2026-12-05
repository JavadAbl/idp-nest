import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  users: vi.fn(),
  user: vi.fn(),
  createUser: vi.fn(),
  grantClaim: vi.fn(),
  revokeClaim: vi.fn(),
  effectiveClaims: vi.fn(),
  revokeAllSessions: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { UsersPage } from './Users.js';
import { ToastProvider } from '../components/Toasts.js';
import type { AdminUser, EffectiveClaimsView } from '../api/client.js';

const USER: AdminUser = {
  id: 'user-1',
  source: 'ad',
  username: 'jdoe',
  email: 'jdoe@corp.local',
  displayName: 'Jane Doe',
  status: 'active',
  createdAt: '2026-11-01T00:00:00Z',
};

const EFFECTIVE: EffectiveClaimsView = {
  user: { id: 'user-1', username: 'jdoe', source: 'ad', status: 'active' },
  grants: [
    {
      claimKey: 'inventory.reports.export',
      provenance: 'admin',
      grantedBy: 'admin',
      reason: 'e2e',
      createdAt: '2026-11-01T00:00:00Z',
      catalogStatus: 'approved',
    },
    {
      claimKey: 'inventory', // service-level wildcard
      provenance: 'group-rule',
      grantedBy: 'group-rule',
      reason: null,
      createdAt: '2026-11-01T00:00:00Z',
      catalogStatus: 'approved',
    },
  ],
};

function renderPage() {
  render(
    <ToastProvider>
      <UsersPage />
    </ToastProvider>,
  );
}

function setup() {
  apiMock.users.mockResolvedValue({ totalCount: 1, items: [USER] });
  apiMock.user.mockResolvedValue(USER);
  apiMock.effectiveClaims.mockResolvedValue(EFFECTIVE);
}

describe('UsersPage', () => {
  it('lists users and opens the detail drawer with effective permissions', async () => {
    setup();
    renderPage();

    await userEvent.click(await screen.findByText('jdoe'));
    expect(await screen.findByText('Effective permissions')).toBeInTheDocument();
    expect(screen.getByText('inventory.reports.export')).toBeInTheDocument();
    // wildcard grants are marked as covering future actions
    expect(screen.getByText(/wildcard/)).toBeInTheDocument();
    // group-rule provenance renders as the AD-group badge
    expect(screen.getByText('AD group')).toBeInTheDocument();
  });

  it('grants a claim: calls the API, shows the notice, refreshes effective view', async () => {
    setup();
    apiMock.grantClaim.mockResolvedValue(undefined);
    renderPage();
    await userEvent.click(await screen.findByText('jdoe'));

    await userEvent.type(screen.getByPlaceholderText(/claim key/), 'inventory.products.list');
    await userEvent.click(screen.getByRole('button', { name: 'Grant' }));

    await waitFor(() => expect(apiMock.grantClaim).toHaveBeenCalledWith('user-1', 'inventory.products.list'));
    expect(await screen.findByRole('status')).toHaveTextContent('granted inventory.products.list');
    // the effective view is re-fetched after a grant
    expect(apiMock.effectiveClaims.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('Grant stays disabled for an empty key', async () => {
    setup();
    renderPage();
    await userEvent.click(await screen.findByText('jdoe'));

    expect(screen.getByRole('button', { name: 'Grant' })).toBeDisabled();
  });

  it('a failed grant surfaces the API message in the alert region', async () => {
    setup();
    apiMock.grantClaim.mockRejectedValue(
      new Error("claim 'ghost.claim.key' is not in the approved catalog"),
    );
    renderPage();
    await userEvent.click(await screen.findByText('jdoe'));

    await userEvent.type(screen.getByPlaceholderText(/claim key/), 'ghost.claim.key');
    await userEvent.click(screen.getByRole('button', { name: 'Grant' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('not in the approved catalog');
  });

  it('revokes a claim key through the drawer', async () => {
    setup();
    apiMock.revokeClaim.mockResolvedValue(undefined);
    renderPage();
    await userEvent.click(await screen.findByText('jdoe'));

    await userEvent.type(screen.getByPlaceholderText(/claim key/), 'inventory.reports.export');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke this key' }));

    await waitFor(() => expect(apiMock.revokeClaim).toHaveBeenCalledWith('user-1', 'inventory.reports.export'));
    expect(await screen.findByRole('status')).toHaveTextContent('revoked inventory.reports.export');
  });

  it('revoke-all-sessions from the drawer sweeps the user (same endpoint as Sessions)', async () => {
    setup();
    apiMock.revokeAllSessions.mockResolvedValue(undefined);
    renderPage();
    await userEvent.click(await screen.findByText('jdoe'));

    await userEvent.click(screen.getByRole('button', { name: 'Revoke all sessions' }));
    await waitFor(() => expect(apiMock.revokeAllSessions).toHaveBeenCalledWith('user-1'));
    expect(await screen.findByRole('status')).toHaveTextContent('all sessions revoked');
  });
});

describe('UsersPage pagination + search (server-side)', () => {
  it('requests page 1 with PAGE_SIZE on mount and shows the total count', async () => {
    setup();
    renderPage();
    await screen.findByText('jdoe');
    expect(apiMock.users).toHaveBeenCalledWith({ page: 1, pageSize: 20, search: '' });
    expect(screen.getByText(/1 total/)).toBeInTheDocument();
  });

  it('next/prev pager drives the requested page', async () => {
    setup();
    apiMock.users.mockResolvedValue({ totalCount: 35, items: [USER] }); // 2 pages
    renderPage();
    await screen.findByText('jdoe');

    await userEvent.click(screen.getByRole('button', { name: /next/ }));
    await waitFor(() => expect(apiMock.users).toHaveBeenCalledWith({ page: 2, pageSize: 20, search: '' }));
    expect(screen.getByText(/page 2 \/ 2/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /prev/ }));
    await waitFor(() => expect(apiMock.users).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, search: '' }));
  });

  it('prev is disabled on page 1; next is disabled on the last page', async () => {
    setup();
    renderPage();
    await screen.findByText('jdoe');
    expect(screen.getByRole('button', { name: /prev/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /next/ })).toBeDisabled(); // 1 user, 1 page
  });

  it('debounced search resets to page 1 and passes the term', async () => {
    setup();
    renderPage();
    await screen.findByText('jdoe');

    await userEvent.type(screen.getByLabelText('search users'), 'jd');
    await waitFor(() => expect(apiMock.users).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, search: 'jd' }), { timeout: 1500 });
    expect(screen.getByPlaceholderText(/no users|search username/)).toBeInTheDocument();
  });

  it('search miss shows the no-match empty state', async () => {
    apiMock.users.mockResolvedValue({ totalCount: 0, items: [] });
    renderPage();
    await screen.findByText(/no users$/);
  });
});

describe('UsersPage create user (local)', () => {
  const CREATED: AdminUser = {
    id: 'user-2',
    source: 'local',
    username: 'jsmith',
    email: 'jsmith@corp.local',
    displayName: 'John Smith',
    status: 'active',
    createdAt: '2026-12-05T00:00:00Z',
  };

  it('creates a local user: form → API call → toast → list refreshed to page 1', async () => {
    setup();
    apiMock.createUser.mockResolvedValue(CREATED);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create user' }));
    const form = screen.getByRole('form', { name: 'create user' });
    await userEvent.type(within(form).getByLabelText(/Username/), 'jsmith');
    await userEvent.type(within(form).getByLabelText(/Temporary password/), 'temp-password-123');
    await userEvent.type(within(form).getByLabelText(/Email/), 'jsmith@corp.local');
    await userEvent.type(within(form).getByLabelText(/Display name/), 'John Smith');
    await userEvent.click(within(form).getByRole('button', { name: 'Create user' }));

    await waitFor(() =>
      expect(apiMock.createUser).toHaveBeenCalledWith({
        username: 'jsmith',
        password: 'temp-password-123',
        email: 'jsmith@corp.local',
        displayName: 'John Smith',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent("user 'jsmith' created");
    // list reset to page 1 with the empty search term
    expect(apiMock.users).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, search: '' });
  });

  it('rejects a short password client-side without calling the API', async () => {
    setup();
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create user' }));
    const form = screen.getByRole('form', { name: 'create user' });
    await userEvent.type(within(form).getByLabelText(/Username/), 'jsmith');
    await userEvent.type(within(form).getByLabelText(/Temporary password/), 'short');
    await userEvent.click(within(form).getByRole('button', { name: 'Create user' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('password must be 10');
    expect(apiMock.createUser).not.toHaveBeenCalled();
  });

  it('surfaces the API error (e.g. duplicate username) in the alert region', async () => {
    setup();
    apiMock.createUser.mockRejectedValue(new Error("username 'jsmith' already exists"));
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create user' }));
    const form = screen.getByRole('form', { name: 'create user' });
    await userEvent.type(within(form).getByLabelText(/Username/), 'jsmith');
    await userEvent.type(within(form).getByLabelText(/Temporary password/), 'temp-password-123');
    await userEvent.click(within(form).getByRole('button', { name: 'Create user' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
    // form stays open so the admin can fix the input
    expect(screen.getByRole('form', { name: 'create user' })).toBeInTheDocument();
  });
});
