import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  bundles: vi.fn(),
  createBundle: vi.fn(),
  updateBundle: vi.fn(),
  deleteBundle: vi.fn(),
  assignBundle: vi.fn(),
  unassignBundle: vi.fn(),
  userBundles: vi.fn(),
  users: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock('../api/client.js', () => ({
  api: apiMock,
  isValidClaimKey: (key: string) => /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*){1,2}$/.test(key),
  isValidClaimSegment: (s: string) => /^[a-z0-9][a-z0-9_-]{1,50}$/.test(s),
}));

import { BundlesPage } from './Bundles.js';
import { ToastProvider } from '../components/Toasts.js';
import type { BundleView, AdminUser } from '../api/client.js';

const EDITOR: BundleView = {
  id: 'bundle-1',
  name: 'hr-editor',
  description: 'HR editor role',
  claims: ['hr.employees.list', 'hr.employees.update'],
  userCount: 3,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

const USERS: AdminUser[] = [
  { id: 'user-1', username: 'jdoe', source: 'ad', status: 'active', email: null, displayName: 'Jane Doe', createdAt: '2026-12-01T00:00:00Z', namespaces: ['hr'] },
  { id: 'user-2', username: 'admin', source: 'local', status: 'active', email: null, displayName: 'Admin', createdAt: '2026-12-01T00:00:00Z', namespaces: [] },
];

/** Catalog tree shared by picker-based tests: two services, wildcards possible. */
const CATALOG = [
  {
    service: 'hr',
    controllers: [
      { controller: 'employees', actions: [
        { action: 'list', source: 'seed', title: 'list employees' },
        { action: 'update', source: 'seed', title: 'update employees' },
      ] },
    ],
  },
  {
    service: 'reports',
    controllers: [
      { controller: 'dashboard', actions: [{ action: 'view', source: 'seed', title: 'view dashboards' }] },
    ],
  },
];

function renderPage() {
  render(
    <ToastProvider>
      <BundlesPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.bundles.mockResolvedValue([EDITOR]);
  apiMock.catalog.mockResolvedValue(CATALOG);
  apiMock.userBundles.mockResolvedValue([]); // the assign drawer's holder probe
});

describe('BundlesPage', () => {
  it('lists bundles with claim badges and holder counts', async () => {
    renderPage();

    const row = (await screen.findByText('HR editor role')).closest('tr');
    expect(row).toHaveTextContent('hr-editor');
    expect(row).toHaveTextContent('hr.employees.list');
    expect(row).toHaveTextContent('hr.employees.update');
    expect(row).toHaveTextContent('3 user(s)');
  });

  it('creates a bundle: claims picked in the catalog tree', async () => {
    apiMock.createBundle.mockResolvedValue({});
    apiMock.bundles.mockResolvedValueOnce([]); // initial load shows the empty state
    renderPage();

    await screen.findByText(/no bundles/i);
    await userEvent.click(screen.getByRole('button', { name: '+ Create bundle' }));

    await userEvent.type(screen.getByLabelText(/name \*/i), 'auditor');
    // both services auto-expand; the controller list is opened by hand
    await userEvent.click(screen.getByRole('button', { name: 'expand reports.dashboard' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'grant reports.dashboard.view' }));

    await userEvent.click(screen.getByRole('button', { name: 'Create bundle' }));
    await waitFor(() =>
      expect(apiMock.createBundle).toHaveBeenCalledWith({
        name: 'auditor',
        claimKeys: ['reports.dashboard.view'],
        description: undefined,
      }),
    );
  });

  it('creates a bundle with a controller wildcard straight from the tree', async () => {
    apiMock.createBundle.mockResolvedValue({});
    apiMock.bundles.mockResolvedValueOnce([]);
    renderPage();

    await screen.findByText(/no bundles/i);
    await userEvent.click(screen.getByRole('button', { name: '+ Create bundle' }));
    await userEvent.type(screen.getByLabelText(/name \*/i), 'hr-reader');

    await userEvent.click(screen.getByRole('checkbox', { name: 'grant all of hr.employees (controller wildcard)' }));

    await userEvent.click(screen.getByRole('button', { name: 'Create bundle' }));
    await waitFor(() =>
      expect(apiMock.createBundle).toHaveBeenCalledWith({
        name: 'hr-reader',
        claimKeys: ['hr.employees'],
        description: undefined,
      }),
    );
  });

  it('blocks submit until the tree has at least one pick', async () => {
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getByRole('button', { name: '+ Create bundle' }));
    await userEvent.type(screen.getByLabelText(/name \*/i), 'auditor');

    const submit = screen.getByRole('button', { name: 'Create bundle' });
    expect(submit).toBeDisabled();
    // no API call, and the picker shows its empty hint
    expect(apiMock.createBundle).not.toHaveBeenCalled();
    expect(screen.getByText(/none — open the catalog below and pick claims/i)).toBeTruthy();
  });

  it('surfaces the API validation message on a server-side rejection', async () => {
    apiMock.createBundle.mockRejectedValue(new Error("claim 'hr.nope.missing' is not in the catalog — no service has declared it"));
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getByRole('button', { name: '+ Create bundle' }));
    await userEvent.type(screen.getByLabelText(/name \*/i), 'auditor');
    await userEvent.click(screen.getByRole('button', { name: 'expand hr.employees' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'grant hr.employees.list' }));

    await userEvent.click(screen.getByRole('button', { name: 'Create bundle' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not in the catalog/i);
  });

  it('edits a bundle: replaces the claim set through the tree', async () => {
    apiMock.updateBundle.mockResolvedValue({});
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'edit' })[0]);
    // the picker is seeded with the current set as removable badges (the
    // same keys also appear in the bundle row — scope to the picker's group)
    const staged = screen.getByRole('group', { name: 'Claim keys selected keys' });
    expect(within(staged).getByText('hr.employees.list')).toBeTruthy();
    expect(within(staged).getByText('hr.employees.update')).toBeTruthy();

    // drop one via its badge ×, keep the other
    await userEvent.click(screen.getByRole('button', { name: 'remove hr.employees.update' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiMock.updateBundle).toHaveBeenCalledWith('bundle-1', {
        name: 'hr-editor',
        description: 'HR editor role',
        claimKeys: ['hr.employees.list'],
      }),
    );
  });

  it('deletes a bundle after a confirm modal that states the holder impact', async () => {
    apiMock.deleteBundle.mockResolvedValue(undefined);
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);
    // the confirm modal states what deleting costs before the API fires
    expect(await screen.findByRole('dialog')).toHaveTextContent(/3 users hold/);
    expect(apiMock.deleteBundle).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Delete bundle' }));
    await waitFor(() => expect(apiMock.deleteBundle).toHaveBeenCalledWith('bundle-1'));
  });

  it('assigns a bundle to a user from the assign drawer', async () => {
    apiMock.users.mockResolvedValue({ items: USERS, totalCount: 2, page: 1, pageSize: 100 });
    apiMock.assignBundle.mockResolvedValue({ assigned: 1, assignedIds: ["user-1"], skipped: [] });
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'assign' })[0]);
    // the drawer lists the users; scope to jdoe's row for its own button
    const jdoeRow = (await screen.findByText('jdoe')).closest('tr')!;
    await userEvent.click(within(jdoeRow).getByRole('button', { name: 'assign' }));
    // called without the optional reason — the API defaults it to 'admin console'
    await waitFor(() => expect(apiMock.assignBundle).toHaveBeenCalledWith('bundle-1', ['user-1']));
  });

  it('removes one assignment from the drawer (unassign keeps direct grants)', async () => {
    apiMock.users.mockResolvedValue({ items: USERS, totalCount: 2, page: 1, pageSize: 100 });
    apiMock.unassignBundle.mockResolvedValue(undefined);
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'assign' })[0]);
    // after a successful assign the row flips to 'remove' (knownHolders)
    apiMock.assignBundle.mockResolvedValue({ assigned: 1, assignedIds: ["user-1"], skipped: [] });
    const jdoeRow = (await screen.findByText('jdoe')).closest('tr')!;
    await userEvent.click(within(jdoeRow).getByRole('button', { name: 'assign' }));
    const removeBtn = await waitFor(() => {
      const btn = within(jdoeRow).queryByRole('button', { name: 'remove' });
      expect(btn).toBeTruthy();
      return btn!;
    });
    await userEvent.click(removeBtn);
    await waitFor(() => expect(apiMock.unassignBundle).toHaveBeenCalledWith('bundle-1', 'user-1'));
  });

  it('probes existing holders on open — a holder row offers remove, not assign', async () => {
    apiMock.users.mockResolvedValue({ items: USERS, totalCount: 2, page: 1, pageSize: 100 });
    // jdoe already holds the bundle (assigned elsewhere): the probe sees it
    apiMock.userBundles.mockImplementation((userId: string) =>
      userId === 'user-1'
        ? Promise.resolve([{ id: 'bundle-1', name: 'hr-editor', claims: [...EDITOR.claims] }])
        : Promise.resolve([]));
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'assign' })[0]);
    await waitFor(() => expect(apiMock.userBundles).toHaveBeenCalledWith('user-1'));
    await waitFor(() => expect(apiMock.userBundles).toHaveBeenCalledWith('user-2'));
    // holder row offers remove straight away, no assign dead-end
    const jdoeRow = (await screen.findByText('jdoe')).closest('tr')!;
    await waitFor(() => {
      expect(within(jdoeRow).queryByRole('button', { name: 'remove' })).toBeTruthy();
      expect(within(jdoeRow).queryByRole('button', { name: 'assign' })).toBeNull();
    });
    // a fresh search reload must not resurrect the removed state (probed set)
    await userEvent.click(within(jdoeRow).getByRole('button', { name: 'remove' }));
    apiMock.unassignBundle.mockResolvedValue(undefined);
    await waitFor(() => expect(apiMock.unassignBundle).toHaveBeenCalledWith('bundle-1', 'user-1'));
    await waitFor(() => {
      expect(within(jdoeRow).queryByRole('button', { name: 'assign' })).toBeTruthy();
    });
  });

  it('searches server-side: the query travels to api.users, results reload', async () => {
    apiMock.users.mockResolvedValue({ items: [USERS[0]], totalCount: 1, page: 1, pageSize: 100 });
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'assign' })[0]);
    await screen.findByText('jdoe');
    await userEvent.type(screen.getByLabelText('search users'), 'jdo');
    await waitFor(() =>
      expect(apiMock.users).toHaveBeenCalledWith(expect.objectContaining({ search: 'jdo', pageSize: 100 })),
    );
    // the reloaded list is what renders
    expect(await screen.findByText('jdoe')).toBeInTheDocument();
    expect(screen.queryByText('admin')).not.toBeInTheDocument();
  });
});
