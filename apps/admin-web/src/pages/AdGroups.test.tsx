import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  adGroups: vi.fn(),
  createLocalGroup: vi.fn(),
  updateAdGroup: vi.fn(),
  deleteAdGroup: vi.fn(),
  adGroupMembers: vi.fn(),
  addLocalGroupMember: vi.fn(),
  removeLocalGroupMember: vi.fn(),
  syncAd: vi.fn(),
  users: vi.fn(),
  roles: vi.fn(),
  allNamespaces: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { AdGroupsPage } from './AdGroups.js';
import { ToastProvider } from '../components/Toasts.js';
import type { AdGroupView, RoleView, AdGroupMember } from '../api/client.js';

const GROUP: AdGroupView = {
  id: 'g1',
  groupKey: 'inventory-admins',
  groupName: 'Inventory-Admins',
  source: 'ad',
  status: 'active',
  namespaces: ['inventory'],
  roles: [{ id: 'r1', name: 'inventory-editor', namespace: 'inventory' }],
  claims: ['inventory.reports.export'],
  memberCount: 2,
  updatedAt: '2026-12-27T00:00:00Z',
};

const LOCAL_GROUP: AdGroupView = {
  id: 'g2',
  groupKey: 'contractors (local)',
  groupName: 'Contractors (local)',
  source: 'local',
  status: 'active',
  namespaces: ['hr'],
  roles: [],
  claims: [],
  memberCount: 1,
  updatedAt: '2026-12-27T00:00:00Z',
};

const ROLE: RoleView = {
  id: 'r1',
  name: 'inventory-editor',
  namespace: 'inventory',
  description: null,
  claims: ['inventory.reports.view'],
  userCount: 0,
  createdAt: '2026-12-27T00:00:00Z',
  updatedAt: '2026-12-27T00:00:00Z',
};

const MEMBERS: AdGroupMember[] = [
  {
    id: 'u1',
    username: 'jdoe',
    displayName: 'Jane Doe',
    email: 'jdoe@corp.local',
    status: 'active',
    adEnabled: true,
    seenAt: '2026-12-27T00:00:00Z',
  },
];

const CATALOG = [
  {
    service: 'inventory',
    controllers: [
      {
        controller: 'reports',
        actions: [{ action: 'export', source: 'broker', title: 'export reports' }],
      },
    ],
  },
];

function renderPage() {
  render(
    <ToastProvider>
      <AdGroupsPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.adGroups.mockResolvedValue({ groups: [GROUP] });
  apiMock.roles.mockResolvedValue([ROLE]);
  apiMock.allNamespaces.mockResolvedValue(['inventory', 'hr']);
  apiMock.catalog.mockResolvedValue(CATALOG);
  apiMock.updateAdGroup.mockResolvedValue(GROUP);
  apiMock.deleteAdGroup.mockResolvedValue(undefined);
  apiMock.createLocalGroup.mockResolvedValue(LOCAL_GROUP);
  apiMock.addLocalGroupMember.mockResolvedValue({ groupId: 'g2', userId: 'u2', added: true });
  apiMock.removeLocalGroupMember.mockResolvedValue(undefined);
  apiMock.users.mockResolvedValue({
    totalCount: 1,
    items: [
      {
        id: 'u2',
        source: 'local',
        username: 'local-user',
        email: null,
        displayName: 'Local User',
        status: 'active',
        createdAt: '2026-12-27T00:00:00Z',
      },
    ],
  });
  apiMock.adGroupMembers.mockResolvedValue({
    groupId: 'g1',
    groupKey: 'inventory-admins',
    groupName: 'Inventory-Admins',
    source: 'ad',
    members: MEMBERS,
  });
  apiMock.syncAd.mockResolvedValue({
    runId: 'run-1',
    trigger: 'manual',
    created: 0,
    updated: 0,
    disabled: 0,
    reenabled: 0,
    rebound: 0,
    groupsUpdated: 2,
    groupsCreated: 1,
    skipped: 0,
    skippedReasons: [],
    totalInDirectory: 62,
    durationMs: 120,
  });
});

describe('AdGroupsPage', () => {
  it('lists auto-provisioned groups with namespaces, roles, claims and members', async () => {
    renderPage();

    const row = (await screen.findByText('Inventory-Admins')).closest('tr');
    expect(row).toHaveTextContent('inventory-admins');
    expect(row).toHaveTextContent('inventory');
    expect(row).toHaveTextContent('inventory-editor');
    expect(row).toHaveTextContent('inventory.reports.export');
    expect(row).toHaveTextContent('2 user(s)');
  });

  it('shows an explanatory empty state', async () => {
    apiMock.adGroups.mockResolvedValueOnce({ groups: [] });
    renderPage();

    await screen.findByText(/no groups yet/i);
    expect(screen.getByRole('button', { name: /local group/i })).toBeInTheDocument();
  });

  it('creates a local group from the modal', async () => {
    renderPage();
    await screen.findByText('Inventory-Admins');

    await userEvent.click(screen.getByRole('button', { name: '+ Local group' }));
    await userEvent.type(screen.getByLabelText(/Group name/), 'Contractors');
    await userEvent.click(screen.getByRole('button', { name: 'Create group' }));
    await waitFor(() => expect(apiMock.createLocalGroup).toHaveBeenCalledWith('Contractors'));
  });

  it('manages local group members: add and remove', async () => {
    apiMock.adGroups.mockResolvedValue({ groups: [GROUP, LOCAL_GROUP] });
    apiMock.adGroupMembers.mockResolvedValue({
      groupId: 'g2',
      groupKey: 'contractors (local)',
      groupName: 'Contractors (local)',
      source: 'local',
      members: MEMBERS,
    });
    renderPage();
    const row = (await screen.findByText('Contractors (local)')).closest('tr')!;
    expect(row).toHaveTextContent('local');

    await userEvent.click(screen.getByRole('button', { name: 'members Contractors (local)' }));
    // candidate user list loads via api.users
    expect(await screen.findByText('local-user')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'add local-user' }));
    await waitFor(() => expect(apiMock.addLocalGroupMember).toHaveBeenCalledWith('g2', 'u2'));

    await userEvent.click(screen.getByRole('button', { name: 'remove jdoe' }));
    await waitFor(() => expect(apiMock.removeLocalGroupMember).toHaveBeenCalledWith('g2', 'u1'));
  });

  it('syncs from AD from the page header and reloads groups', async () => {
    renderPage();
    await screen.findByText('Inventory-Admins');

    const before = apiMock.adGroups.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Sync from AD' }));
    await waitFor(() => expect(apiMock.syncAd).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(apiMock.adGroups.mock.calls.length).toBeGreaterThan(before));
    expect(await screen.findByText(/1 new AD group/i)).toBeInTheDocument();
  });

  it('disables a group via two-step API call', async () => {
    renderPage();
    await screen.findByText('Inventory-Admins');

    await userEvent.click(screen.getByRole('button', { name: 'disable Inventory-Admins' }));
    await waitFor(() => expect(apiMock.updateAdGroup).toHaveBeenCalledWith('g1', { status: 'disabled' }));
  });

  it('edits an AD group: status, namespaces, roles, and claims', async () => {
    renderPage();
    await screen.findByText('Inventory-Admins');

    await userEvent.click(screen.getByRole('button', { name: 'edit Inventory-Admins' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // toggle a namespace off and back on
    await userEvent.click(screen.getByRole('button', { name: 'remove namespace inventory' }));
    await userEvent.click(screen.getByRole('button', { name: 'assign namespace inventory' }));

    // role checkbox already checked; claims come from ClaimTreePicker
    await userEvent.click(screen.getByRole('checkbox', { name: 'assign role inventory-editor' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'assign role inventory-editor' }));

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(apiMock.updateAdGroup).toHaveBeenCalledWith('g1', {
        status: 'active',
        namespaces: ['inventory'],
        roleIds: ['r1'],
        claimKeys: ['inventory.reports.export'],
      }),
    );
  });

  it('opens the members modal and loads observed members', async () => {
    renderPage();
    await screen.findByText('Inventory-Admins');

    await userEvent.click(screen.getByRole('button', { name: 'members Inventory-Admins' }));
    await waitFor(() => expect(apiMock.adGroupMembers).toHaveBeenCalledWith('g1'));
    expect(await screen.findByText('jdoe')).toBeInTheDocument();
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
  });

  it('deletes a local group after confirmation (AD groups cannot be deleted)', async () => {
    apiMock.adGroups.mockResolvedValue({ groups: [GROUP, LOCAL_GROUP] });
    renderPage();
    await screen.findByText('Contractors (local)');

    // AD group delete is disabled — it is provisioned from the directory
    expect(screen.getByRole('button', { name: 'delete Inventory-Admins' })).toBeDisabled();

    await userEvent.click(screen.getByRole('button', { name: 'delete Contractors (local)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(apiMock.deleteAdGroup).toHaveBeenCalledWith('g2'));
  });
});
