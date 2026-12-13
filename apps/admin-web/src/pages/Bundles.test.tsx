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
}));
vi.mock('../api/client.js', () => ({
  api: apiMock,
  isValidClaimKey: (key: string) => /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*){1,2}$/.test(key),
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
  { id: 'user-1', username: 'jdoe', source: 'ad', status: 'active', email: null, displayName: 'Jane Doe', createdAt: '2026-12-01T00:00:00Z' },
  { id: 'user-2', username: 'admin', source: 'local', status: 'active', email: null, displayName: 'Admin', createdAt: '2026-12-01T00:00:00Z' },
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

  it('creates a bundle: name + newline-separated claim keys', async () => {
    apiMock.createBundle.mockResolvedValue({});
    apiMock.bundles.mockResolvedValueOnce([]); // initial load shows the empty state
    renderPage();

    await screen.findByText(/no bundles/i);
    await userEvent.click(screen.getByRole('button', { name: '+ Create bundle' }));

    await userEvent.type(screen.getByLabelText(/name \*/i), 'auditor');
    await userEvent.type(
      screen.getByLabelText(/claim keys \*/i),
      'reports.dashboard.view',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Create bundle' }));
    await waitFor(() =>
      expect(apiMock.createBundle).toHaveBeenCalledWith({
        name: 'auditor',
        claimKeys: ['reports.dashboard.view'],
        description: undefined,
      }),
    );
  });

  it('rejects an invalid claim key client-side without calling the API', async () => {
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getByRole('button', { name: '+ Create bundle' }));
    await userEvent.type(screen.getByLabelText(/name \*/i), 'auditor');
    // 'HR EMPLOYEES' — uppercase spaces: not a claim key
    await userEvent.type(screen.getByLabelText(/claim keys \*/i), 'HR EMPLOYEES');

    await userEvent.click(screen.getByRole('button', { name: 'Create bundle' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not a valid claim key/i);
    expect(apiMock.createBundle).not.toHaveBeenCalled();
  });

  it('surfaces the API validation message on a server-side rejection', async () => {
    apiMock.createBundle.mockRejectedValue(new Error("claim 'hr.nope.missing' is not in the catalog — no service has declared it"));
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getByRole('button', { name: '+ Create bundle' }));
    await userEvent.type(screen.getByLabelText(/name \*/i), 'auditor');
    await userEvent.type(screen.getByLabelText(/claim keys \*/i), 'hr.nope.missing');

    await userEvent.click(screen.getByRole('button', { name: 'Create bundle' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not in the catalog/i);
  });

  it('edits a bundle: replaces the claim set through the edit form', async () => {
    apiMock.updateBundle.mockResolvedValue({});
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'edit' })[0]);
    const textarea = screen.getByLabelText(/claim keys \(one per line\)/i);
    // seeded with the current set, one per line
    expect(textarea).toHaveValue('hr.employees.list\nhr.employees.update');

    await userEvent.clear(textarea);
    await userEvent.type(textarea, 'hr.employees.list');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiMock.updateBundle).toHaveBeenCalledWith('bundle-1', {
        name: 'hr-editor',
        description: 'HR editor role',
        claimKeys: ['hr.employees.list'],
      }),
    );
  });

  it('deletes a bundle after confirm', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    apiMock.deleteBundle.mockResolvedValue(undefined);
    renderPage();
    await screen.findByText('HR editor role');

    await userEvent.click(screen.getAllByRole('button', { name: 'delete' })[0]);
    await waitFor(() => expect(apiMock.deleteBundle).toHaveBeenCalledWith('bundle-1'));
    vi.unstubAllGlobals();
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
});
