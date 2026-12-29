import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  users: vi.fn(),
  user: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  grantClaim: vi.fn(),
  bulkGrantClaim: vi.fn(),
  revokeClaim: vi.fn(),
  effectiveClaims: vi.fn(),
  catalog: vi.fn(),
  userNamespaces: vi.fn().mockResolvedValue({ userId: 'user-1', namespaces: [], rows: [] }),
  userSetNamespaces: vi.fn(),
  userSetNamespaceStatus: vi.fn(),
  allNamespaces: vi.fn().mockResolvedValue(['hr', 'sales']),
  // roles (docs/04) — none held, none defined, by default
  userRoles: vi.fn().mockResolvedValue([]),
  roles: vi.fn().mockResolvedValue([]),
  assignRole: vi.fn(),
  unassignRole: vi.fn(),
  revokeAllSessions: vi.fn(),
  syncAd: vi.fn(),
  adSyncStatus: vi.fn(),
}));
vi.mock('../api/client.js', () => ({
  api: apiMock,
  // the real helper is a pure regex — mirror it so the page's validation works
  isValidClaimKey: (key: string) => /^[a-z0-9][a-z0-9_-]*(\.[a-z0-9][a-z0-9_-]*){1,2}$/.test(key),
}));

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
  namespaces: ['hr', 'inventory'],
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
  // the picker loads the same tree the Catalog page shows
  apiMock.catalog.mockResolvedValue(CATALOG);
  // directory sync: no DC configured → the modal degrades to a hint
  apiMock.adSyncStatus.mockRejectedValue(new Error('unavailable'));
}

/** Catalog tree used by picker-based tests. */
const CATALOG = [
  {
    service: 'inventory',
    controllers: [
      { controller: 'products', actions: [
        { action: 'list', source: 'seed', title: 'list products' },
        { action: 'update', source: 'seed', title: 'update products' },
      ] },
      { controller: 'reports', actions: [
        { action: 'view', source: 'seed', title: 'view reports' },
        { action: 'export', source: 'seed', title: 'export reports' },
      ] },
    ],
  },
  { service: 'hr', controllers: [{ controller: 'employees', actions: [{ action: 'list', source: 'seed', title: 'list employees' }] }] },
];

/** Open the detail modal for a user and switch to one of its tabs. */
async function openUserAtTab(username: string, tab: 'Overview' | 'Edit' | 'Namespaces' | 'Roles' | 'Grants' | 'Effective') {
  await userEvent.click(await screen.findByText(username));
  await userEvent.click(await screen.findByRole('tab', { name: tab }));
}

describe('UsersPage', () => {
  it('lists users and opens the detail modal with effective permissions', async () => {
    setup();
    renderPage();

    await openUserAtTab('jdoe', 'Effective');
    expect(await screen.findByText('Effective permissions')).toBeInTheDocument();
    // wildcard grants are marked as covering future actions
    expect(screen.getByText(/wildcard \(covers future actions\)/)).toBeInTheDocument();
    // group-rule provenance renders as the AD-group badge
    expect(screen.getByText('AD group')).toBeInTheDocument();
    // the same direct grant shows as a picker badge on the Grants tab
    await userEvent.click(screen.getByRole('tab', { name: 'Grants' }));
    expect((await screen.findAllByText('inventory.reports.export')).length).toBeGreaterThan(0);
  });

  it("flags legacy svc: grants as 'service (legacy)' — services can no longer grant", async () => {
    setup();
    // A grant written before the console-only policy: grantedBy is svc:<ns>.
    apiMock.effectiveClaims.mockResolvedValue({
      user: EFFECTIVE.user,
      grants: [
        {
          claimKey: 'inventory.reports.view',
          provenance: 'broker',
          grantedBy: 'svc:inventory',
          reason: 'promoted to warehouse manager',
          createdAt: '2026-11-01T00:00:00Z',
          catalogStatus: 'approved',
        },
      ],
    } satisfies EffectiveClaimsView);
    renderPage();
    await openUserAtTab('jdoe', 'Effective');

    const badge = await screen.findByText('service (legacy)');
    expect(badge).toBeInTheDocument();
    // the raw svc: marker moves to the tooltip instead of being the label
    expect(badge).toHaveAttribute('title', expect.stringContaining('svc:inventory'));
    expect(screen.queryByText('svc:inventory')).not.toBeInTheDocument();
  });

  it('seeds the tree on load: direct grants checked+editable, group/role ones locked', async () => {
    setup();
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    // the direct admin grant arrives checked. It sits under the held group
    // wildcard, so it renders with the locked suffix — it IS covered by the
    // broader AD-rule grant; nothing to grant again until the wildcard goes.
    const direct = await screen.findByRole('checkbox', {
      name: 'grant inventory.reports.export — from role/AD rule',
    });
    expect(direct).toBeChecked();
    expect(direct).toBeDisabled();

    // the AD-group service wildcard arrives LOCKED: checked, disabled, badged
    const wildcard = screen.getByRole('checkbox', {
      name: /grant the whole inventory namespace \(wildcard\) — from role\/AD rule/,
    });
    expect(wildcard).toBeChecked();
    expect(wildcard).toBeDisabled();
    // and every row it covers shows the same locked-on state (cascade display)
    const inherited = screen.getByRole('checkbox', {
      name: /grant all of inventory\.products \(controller wildcard\) — from role\/AD rule/,
    });
    expect(inherited).toBeChecked();
    expect(inherited).toBeDisabled();
    // the held key is also a lock badge in the selected-keys row
    expect(screen.getByTitle('from role/AD rule — managed outside this picker')).toBeInTheDocument();
    // the effective table still shows the real provenance for the same key
    await userEvent.click(screen.getByRole('tab', { name: 'Effective' }));
    expect(screen.getByText('AD group')).toBeInTheDocument();
  });

  it('a direct grant OUTSIDE any held wildcard stays editable and revoke-able', async () => {
    setup();
    // only the direct grant, no group wildcard over it
    apiMock.effectiveClaims.mockResolvedValue({
      user: EFFECTIVE.user,
      grants: [EFFECTIVE.grants[0]], // inventory.reports.export (admin)
    });
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    const direct = await screen.findByRole('checkbox', { name: 'grant inventory.reports.export' });
    expect(direct).toBeChecked();
    expect(direct).not.toBeDisabled();
    // its Revoke button is offered straight away
    expect(screen.getByRole('button', { name: 'Revoke inventory.reports.export' })).toBeInTheDocument();
  });

  it('picking a parent wildcard checks every child row (display cascade)', async () => {
    setup();
    // no current grants — the tree starts clean
    apiMock.effectiveClaims.mockResolvedValue({ user: EFFECTIVE.user, grants: [] });
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    // pick the whole service → every controller and action row shows on
    // (wait for the catalog fetch — the tree is async)
    const svcBox = await screen.findByRole('checkbox', { name: 'grant the whole inventory namespace (wildcard)' });
    await userEvent.click(svcBox);
    // controllers auto-open when they turn on; leaves render then
    await screen.findByRole('checkbox', { name: 'grant inventory.products.list' });

    for (const ctrl of ['products', 'reports']) {
      expect(screen.getByRole('checkbox', { name: `grant all of inventory.${ctrl} (controller wildcard)` })).toBeChecked();
    }
    for (const leaf of ['inventory.products.list', 'inventory.products.update', 'inventory.reports.view', 'inventory.reports.export']) {
      expect(screen.getByRole('checkbox', { name: `grant ${leaf}` })).toBeChecked();
    }
    // one key in the badges — the service wildcard
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('unchecking one child splits the parent wildcard into the remaining children', async () => {
    setup();
    apiMock.effectiveClaims.mockResolvedValue({ user: EFFECTIVE.user, grants: [] });
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    // pick the products controller, then turn one of its actions off
    const ctrlBox = await screen.findByRole('checkbox', { name: 'grant all of inventory.products (controller wildcard)' });
    await userEvent.click(ctrlBox);
    // the controller auto-opens when it turns on — its leaves are visible
    await userEvent.click(screen.getByRole('checkbox', { name: 'grant inventory.products.list' }));

    // the wildcard was refined, not cleared: the sibling survives as its own key
    const staged = screen.getByRole('group', { name: 'Grant / revoke claims selected keys' });
    expect(within(staged).getByText('inventory.products.update')).toBeInTheDocument();
    expect(within(staged).queryByText('inventory.products.list')).not.toBeInTheDocument();
    expect(within(staged).queryByText('inventory.products')).not.toBeInTheDocument();
    // the unrefined row is unchecked again
    expect(screen.getByRole('checkbox', { name: 'grant inventory.products.list' })).not.toBeChecked();
  });

  it('grants a claim picked in the tree: API called, notice shown, effective view refreshed', async () => {
    setup();
    apiMock.grantClaim.mockResolvedValue(undefined);
    apiMock.effectiveClaims.mockResolvedValue({ user: EFFECTIVE.user, grants: [] });
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    // open the controller, then pick its leaf (tree must finish loading first)
    await userEvent.click(await screen.findByRole('button', { name: 'expand inventory.products' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'grant inventory.products.list' }));
    await userEvent.click(screen.getByRole('button', { name: 'Grant key' }));

    await waitFor(() => expect(apiMock.grantClaim).toHaveBeenCalledWith('user-1', 'inventory.products.list'));
    expect(await screen.findByRole('status')).toHaveTextContent('granted inventory.products.list');
    // the effective view is re-fetched after a grant
    expect(apiMock.effectiveClaims.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('Grant stays disabled with nothing picked', async () => {
    setup();
    apiMock.effectiveClaims.mockResolvedValue({ user: EFFECTIVE.user, grants: [] });
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    expect(screen.getByRole('button', { name: 'Grant key' })).toBeDisabled();
  });

  it('a failed grant surfaces the API message in the alert region', async () => {
    setup();
    apiMock.grantClaim.mockRejectedValue(
      new Error("claim 'ghost.claim.key' is not in the approved catalog"),
    );
    apiMock.effectiveClaims.mockResolvedValue({ user: EFFECTIVE.user, grants: [] });
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    await userEvent.click(await screen.findByRole('checkbox', { name: 'grant all of inventory.products (controller wildcard)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Grant key' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('not in the approved catalog');
  });

  it('revokes a seeded key from the modal and refreshes from the API', async () => {
    setup();
    apiMock.revokeClaim.mockResolvedValue(undefined);
    renderPage();
    await openUserAtTab('jdoe', 'Grants');

    // seeded direct grant → its Revoke button is already there
    await userEvent.click(screen.getByRole('button', { name: 'Revoke inventory.reports.export' }));

    await waitFor(() => expect(apiMock.revokeClaim).toHaveBeenCalledWith('user-1', 'inventory.reports.export'));
    expect(await screen.findByRole('status')).toHaveTextContent('revoked inventory.reports.export');
    // the modal re-derives its seed from the refreshed effective view
    expect(apiMock.effectiveClaims.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('revoke-all-sessions from the modal sweeps the user (same endpoint as Sessions)', async () => {
    setup();
    apiMock.revokeAllSessions.mockResolvedValue(undefined);
    renderPage();
    await openUserAtTab('jdoe', 'Overview');

    await userEvent.click(screen.getByRole('button', { name: 'Revoke all sessions' }));
    await waitFor(() => expect(apiMock.revokeAllSessions).toHaveBeenCalledWith('user-1'));
    expect(await screen.findByRole('status')).toHaveTextContent('all sessions revoked');
  });

  it('role assignment requires the role\u2019s namespace: eligible on, ineligible disabled with reason', async () => {
    setup();
    // one hr-namespace role (eligible: user holds hr) + one sales-namespace
    // role (ineligible: user holds hr+inventory but NOT sales)
    apiMock.roles.mockResolvedValue([
      { id: 'b-hr', name: 'hr-editor', namespace: 'hr', description: null, claims: ['hr.employees.list', 'hr.employees.update'], userCount: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
      { id: 'b-sales', name: 'sales-closer', namespace: 'sales', description: null, claims: ['sales.deals.close'], userCount: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
    ]);
    apiMock.userRoles.mockResolvedValue([]);
    renderPage();
    await openUserAtTab('jdoe', 'Roles');

    const hrBtn = (await screen.findByRole('button', { name: /hr-editor/ })) as HTMLButtonElement;
    const salesBtn = screen.getByRole('button', { name: /sales-closer/ }) as HTMLButtonElement;

    // hr-editor's namespace is hr (held) → assignable
    expect(hrBtn.disabled).toBe(false);
    expect(hrBtn.title).not.toMatch(/needs:/);
    // sales-closer's namespace is sales (not held) → disabled, reason in the
    // title and a visible 'needs sales' badge on the row (redesign: the
    // reason is on the page, not only in the tooltip)
    expect(salesBtn.disabled).toBe(true);
    expect(salesBtn.title).toMatch(/needs: sales — assign the namespace first/);
    expect(screen.getByText('needs sales')).toBeInTheDocument();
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

describe('UsersPage directory sync + bulk grant (docs/03)', () => {
  const RUN = {
    id: 'run-1',
    trigger: 'manual' as const,
    status: 'success' as const,
    startedAt: '2026-12-05T09:00:00Z',
    finishedAt: '2026-12-05T09:00:02Z',
    created: 3,
    updated: 1,
    disabled: 0,
    reenabled: 0,
    skipped: 0,
    error: null,
  };

  it('syncs from the header-action modal: status loads on open, sync refreshes the list', async () => {
    setup();
    apiMock.adSyncStatus.mockResolvedValue({ running: false, adUsers: 4, runs: [RUN] });
    apiMock.syncAd.mockResolvedValue({
      runId: 'run-2',
      trigger: 'manual',
      created: 2,
      updated: 0,
      disabled: 1,
      reenabled: 0,
      skipped: 1,
      skippedReasons: [{ username: 'jsmith', reason: 'username already exists as a local user' }],
      totalInDirectory: 7,
      durationMs: 120,
    });
    renderPage();
    await screen.findByText('jdoe');

    // the sync section is gone from the page body — it lives in a modal now,
    // and its status is NOT fetched until the modal opens
    expect(screen.queryByText(/AD users imported/)).not.toBeInTheDocument();
    expect(apiMock.adSyncStatus).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /Directory sync/ }));
    expect(await screen.findByText(/4 AD users imported/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sync from AD' }));

    await waitFor(() => expect(apiMock.syncAd).toHaveBeenCalled());
    const statuses = await screen.findAllByRole('status');
    expect(statuses.some((el) => /2 new/.test(el.textContent ?? ''))).toBe(true);
    // the skipped account is reported as an error toast, not silently dropped
    const alerts = await screen.findAllByRole('alert');
    expect(alerts.some((el) => /jsmith/.test(el.textContent ?? ''))).toBe(true);
  });

  it('degrades to the not-available hint inside the modal when no DC is configured', async () => {
    setup(); // adSyncStatus rejects — dev mode has no domain controller
    renderPage();
    await screen.findByText('jdoe');

    await userEvent.click(screen.getByRole('button', { name: /Directory sync/ }));
    expect(await screen.findByText(/directory sync not available/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync from AD' })).not.toBeInTheDocument();
  });

  it('filters by source and sends the param to the API', async () => {
    setup();
    renderPage();
    await screen.findByText('jdoe');

    await userEvent.click(screen.getByRole('button', { name: 'AD' }));
    await waitFor(() =>
      expect(apiMock.users).toHaveBeenLastCalledWith({ page: 1, pageSize: 20, search: '', source: 'ad' }),
    );
  });

  it('an AD user the directory reports as disabled shows status disabled, not active', async () => {
    apiMock.users.mockResolvedValue({
      totalCount: 1,
      items: [{ ...USER, adEnabled: false }],
    });
    apiMock.adSyncStatus.mockRejectedValue(new Error('unavailable'));
    renderPage();

    expect(await screen.findByText(/disabled in AD/)).toBeInTheDocument();
    // the main status chip must NOT claim active — effective status is disabled
    expect(screen.queryByText('active')).not.toBeInTheDocument();
    expect(screen.getByText('disabled')).toBeInTheDocument();
  });

  it('bulk-grants a controller wildcard picked in the tree to the selected users', async () => {
    setup();
    apiMock.bulkGrantClaim.mockResolvedValue({ granted: 1, skipped: [] });
    renderPage();
    await screen.findByText('jdoe');

    // select a row → floating bar → bulk-actions modal (Grant claims tab)
    await userEvent.click(screen.getByLabelText('select jdoe'));
    await userEvent.click(screen.getByRole('button', { name: 'Bulk actions' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'grant all of inventory.products (controller wildcard)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Grant to selected' }));

    await waitFor(() =>
      expect(apiMock.bulkGrantClaim).toHaveBeenCalledWith(['user-1'], 'inventory.products'),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('granted inventory.products to 1 user(s)');
  });

  it('keeps Grant to selected disabled until a key is picked (no silent no-op)', async () => {
    setup();
    renderPage();
    await screen.findByText('jdoe');

    await userEvent.click(screen.getByLabelText('select jdoe'));
    await userEvent.click(screen.getByRole('button', { name: 'Bulk actions' }));
    expect(await screen.findByRole('button', { name: 'Grant to selected' })).toBeDisabled();
    expect(apiMock.bulkGrantClaim).not.toHaveBeenCalled();
  });

  it('bulk modal also assigns roles to the whole selection', async () => {
    setup();
    apiMock.roles.mockResolvedValue([
      { id: 'b-hr', name: 'hr-editor', namespace: 'hr', description: null, claims: ['hr.employees.list'], userCount: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
    ]);
    apiMock.assignRole.mockResolvedValue({ assigned: 1, skipped: [] });
    renderPage();
    await screen.findByText('jdoe');

    await userEvent.click(screen.getByLabelText('select jdoe'));
    await userEvent.click(screen.getByRole('button', { name: 'Bulk actions' }));
    await userEvent.click(await screen.findByRole('tab', { name: 'Assign roles' }));
    await userEvent.click(await screen.findByRole('button', { name: /Assign/ }));

    await waitFor(() => expect(apiMock.assignRole).toHaveBeenCalledWith('b-hr', ['user-1']));
    expect(await screen.findByRole('status')).toHaveTextContent(/hr-editor assigned to 1 user/);
  });

  it('select-all on the page toggles every visible row', async () => {
    apiMock.users.mockResolvedValue({
      totalCount: 2,
      items: [USER, { ...USER, id: 'user-2', username: 'asmith' }],
    });
    apiMock.user.mockResolvedValue(USER);
    apiMock.effectiveClaims.mockResolvedValue(EFFECTIVE);
    apiMock.adSyncStatus.mockRejectedValue(new Error('unavailable'));
    renderPage();
    await screen.findByText('jdoe');

    await userEvent.click(screen.getByLabelText('select all on page'));
    expect(await screen.findByText('2 selected')).toBeInTheDocument();
  });
});

describe('UsersPage edit user', () => {
  it('edits a local user: profile fields, status and optional new password', async () => {
    const LOCAL: AdminUser = {
      id: 'user-3',
      source: 'local',
      username: 'luser',
      email: 'luser@corp.local',
      displayName: 'Local User',
      status: 'active',
      createdAt: '2026-12-05T00:00:00Z',
    };
    apiMock.users.mockResolvedValue({ totalCount: 1, items: [LOCAL] });
    apiMock.user.mockResolvedValue(LOCAL);
    apiMock.effectiveClaims.mockResolvedValue({ user: null, grants: [] });
    apiMock.updateUser.mockResolvedValue({ ...LOCAL, username: 'luser2', displayName: 'Renamed' });
    renderPage();

    await openUserAtTab('luser', 'Edit');
    const form = screen.getByRole('form', { name: 'edit user' });
    const username = within(form).getByLabelText(/Username/);
    await userEvent.clear(username);
    await userEvent.type(username, 'luser2');
    const displayName = within(form).getByLabelText(/Display name/);
    await userEvent.clear(displayName);
    await userEvent.type(displayName, 'Renamed');
    await userEvent.type(within(form).getByLabelText(/New password/), 'new-password-123');
    await userEvent.click(within(form).getByRole('button', { name: /Save changes/ }));

    await waitFor(() =>
      expect(apiMock.updateUser).toHaveBeenCalledWith('user-3', {
        username: 'luser2',
        email: 'luser@corp.local',
        displayName: 'Renamed',
        status: 'active',
        password: 'new-password-123',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent("user 'luser2' updated");
  });

  it('AD users: profile and password fields are disabled, only status can be saved', async () => {
    setup();
    apiMock.updateUser.mockResolvedValue({ ...USER, status: 'disabled' });
    renderPage();

    await openUserAtTab('jdoe', 'Edit');
    const form = screen.getByRole('form', { name: 'edit user' });
    expect(within(form).getByLabelText(/Username/)).toBeDisabled();
    expect(within(form).getByLabelText(/Email/)).toBeDisabled();
    expect(within(form).queryByLabelText(/New password/)).not.toBeInTheDocument();

    await userEvent.selectOptions(within(form).getByLabelText(/Status/), 'disabled');
    await userEvent.click(within(form).getByRole('button', { name: /Save changes/ }));

    await waitFor(() => expect(apiMock.updateUser).toHaveBeenCalledWith('user-1', { status: 'disabled' }));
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
    await userEvent.type(within(form).getByLabelText(/^Password/), 'permanent-password-123');
    await userEvent.type(within(form).getByLabelText(/Email/), 'jsmith@corp.local');
    await userEvent.type(within(form).getByLabelText(/Display name/), 'John Smith');
    await userEvent.click(within(form).getByRole('button', { name: 'Create user' }));

    await waitFor(() =>
      expect(apiMock.createUser).toHaveBeenCalledWith({
        username: 'jsmith',
        password: 'permanent-password-123',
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
    await userEvent.type(within(form).getByLabelText(/^Password/), 'short');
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
    await userEvent.type(within(form).getByLabelText(/^Password/), 'permanent-password-123');
    await userEvent.click(within(form).getByRole('button', { name: 'Create user' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
    // form stays open so the admin can fix the input
    expect(screen.getByRole('form', { name: 'create user' })).toBeInTheDocument();
  });

  it('toggles a namespace membership status and applies status to all namespaces', async () => {
    setup();
    apiMock.userNamespaces.mockResolvedValue({
      userId: 'user-1',
      namespaces: ['hr', 'inventory'],
      rows: [
        { service: 'hr', assignedBy: 'admin', assignedAt: '2026-12-01T00:00:00Z', status: 'active', statusUpdatedBy: null, statusUpdatedAt: null },
        { service: 'inventory', assignedBy: 'admin', assignedAt: '2026-12-01T00:00:00Z', status: 'disabled', statusUpdatedBy: 'admin', statusUpdatedAt: '2026-12-02T00:00:00Z' },
      ],
    });
    apiMock.userSetNamespaceStatus.mockResolvedValue({ userId: 'user-1', service: 'hr', status: 'disabled' });
    apiMock.userSetNamespaces.mockResolvedValue({ userId: 'user-1', added: [], removed: [], kept: ['hr', 'inventory'], namespaces: ['hr', 'inventory'] });
    renderPage();

    await openUserAtTab('jdoe', 'Namespaces');

    // per-namespace toggle: hr is active → button offers disable
    const disableHr = await screen.findByRole('button', { name: 'disable hr' });
    await userEvent.click(disableHr);
    await waitFor(() => expect(apiMock.userSetNamespaceStatus).toHaveBeenCalledWith('user-1', 'hr', 'disabled'));

    // bulk: disable all held namespaces
    apiMock.userSetNamespaceStatus.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'disable all' }));
    await waitFor(() =>
      expect(apiMock.userSetNamespaces).toHaveBeenCalledWith('user-1', ['hr', 'inventory'], {
        hr: 'disabled',
        inventory: 'disabled',
      }),
    );
  });

  it('role assignment is ineligible when the role namespace membership is disabled', async () => {
    setup();
    apiMock.user.mockResolvedValue({
      ...USER,
      namespaces: ['hr'],
      namespaceStatuses: { hr: 'disabled' },
    });
    apiMock.roles.mockResolvedValue([
      { id: 'b-hr', name: 'hr-editor', namespace: 'hr', description: null, claims: ['hr.employees.list'], userCount: 0, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' },
    ]);
    apiMock.userRoles.mockResolvedValue([]);
    renderPage();

    await openUserAtTab('jdoe', 'Roles');
    const assign = await screen.findByRole('button', { name: 'assign hr-editor' });
    expect(assign).toBeDisabled();
    expect(screen.getByText('disabled in hr')).toBeInTheDocument();
  });
});
