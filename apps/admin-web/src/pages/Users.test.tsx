import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  users: vi.fn(),
  user: vi.fn(),
  grantClaim: vi.fn(),
  revokeClaim: vi.fn(),
  effectiveClaims: vi.fn(),
  revokeAllSessions: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { UsersPage } from './Users.js';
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

function setup() {
  apiMock.users.mockResolvedValue({ totalCount: 1, items: [USER] });
  apiMock.user.mockResolvedValue(USER);
  apiMock.effectiveClaims.mockResolvedValue(EFFECTIVE);
}

describe('UsersPage', () => {
  it('lists users and opens the detail drawer with effective permissions', async () => {
    setup();
    render(<UsersPage />);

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
    render(<UsersPage />);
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
    render(<UsersPage />);
    await userEvent.click(await screen.findByText('jdoe'));

    expect(screen.getByRole('button', { name: 'Grant' })).toBeDisabled();
  });

  it('a failed grant surfaces the API message in the alert region', async () => {
    setup();
    apiMock.grantClaim.mockRejectedValue(
      new Error("claim 'ghost.claim.key' is not in the approved catalog"),
    );
    render(<UsersPage />);
    await userEvent.click(await screen.findByText('jdoe'));

    await userEvent.type(screen.getByPlaceholderText(/claim key/), 'ghost.claim.key');
    await userEvent.click(screen.getByRole('button', { name: 'Grant' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('not in the approved catalog');
  });

  it('revokes a claim key through the drawer', async () => {
    setup();
    apiMock.revokeClaim.mockResolvedValue(undefined);
    render(<UsersPage />);
    await userEvent.click(await screen.findByText('jdoe'));

    await userEvent.type(screen.getByPlaceholderText(/claim key/), 'inventory.reports.export');
    await userEvent.click(screen.getByRole('button', { name: 'Revoke this key' }));

    await waitFor(() => expect(apiMock.revokeClaim).toHaveBeenCalledWith('user-1', 'inventory.reports.export'));
    expect(await screen.findByRole('status')).toHaveTextContent('revoked inventory.reports.export');
  });

  it('revoke-all-sessions from the drawer sweeps the user (same endpoint as Sessions)', async () => {
    setup();
    apiMock.revokeAllSessions.mockResolvedValue(undefined);
    render(<UsersPage />);
    await userEvent.click(await screen.findByText('jdoe'));

    await userEvent.click(screen.getByRole('button', { name: 'Revoke all sessions' }));
    await waitFor(() => expect(apiMock.revokeAllSessions).toHaveBeenCalledWith('user-1'));
    expect(await screen.findByRole('status')).toHaveTextContent('all sessions revoked');
  });
});
