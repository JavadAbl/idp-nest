import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type AdminUser,
  type AdSyncStatus,
  type RoleView,
  type EffectiveClaimsView,
  type UserRoleRow,
  type UserNamespacesView,
} from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { RefreshCw } from 'lucide-react';
import { Alert, Button, Checkbox, Chip, IconButton, TextField, ToggleButton, ToggleButtonGroup } from '@mui/material';
import { PageHeader } from '../components/PageHeader.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Modal } from '../components/Modal.js';
import { UserDetailModal } from '../components/UserDetailModal.js';
import { BulkActionsModal } from '../components/BulkActionsModal.js';

/**
 * Users: list + tabbed detail modal + tabbed bulk-actions modal.
 * Grants must reference catalog keys (service[.controller[.action]]) — the
 * IdP rejects anything else, so validate client-side for a fast error
 * message.
 *
 * Directory import (docs/03): "Sync from AD" pulls the whole domain so users
 * can be granted claims BEFORE their first login. Imported rows carry
 * adEnabled from the directory; a row that is disabled in AD shows a badge
 * and is refused at login even if status is still active. The sync lives in
 * a header-action modal — it is an occasional admin job, not page content.
 */
export function UsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [selected, setSelected] = useState<AdminUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  // keys staged for grant/revoke in the modal — picked in the catalog tree.
  // grantKeys = the user's current DIRECT grants (editable); coveredKeys =
  // everything they hold via roles/AD-group rules (locked rows in the tree).
  const [grantKeys, setGrantKeys] = useState<string[]>([]);
  const [coveredKeys, setCoveredKeys] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [effective, setEffective] = useState<EffectiveClaimsView | null>(null);
  // Namespace memberships (docs/06): what the selected user currently holds.
  const [nsView, setNsView] = useState<UserNamespacesView | null>(null);
  const [nsDraft, setNsDraft] = useState<string[]>([]);
  const [nsOptions, setNsOptions] = useState<string[]>([]);
  const [nsBusy, setNsBusy] = useState(false);
  // Roles (docs/04): the ones this user holds + the full list for
  // assign/unassign in the modal.
  const [userRoles, setUserRoles] = useState<UserRoleRow[]>([]);
  const [allRoles, setAllRoles] = useState<RoleView[]>([]);
  const [roleBusy, setRoleBusy] = useState(false);
  const { toast } = useToast();
  // Detail modal opens ⇒ load this user's memberships + the known namespace list.
  useEffect(() => {
    if (!selected) return;
    setNsView(null);
    setEditError(null);
    setEditForm({
      username: selected.username,
      email: selected.email ?? '',
      displayName: selected.displayName ?? '',
      status: selected.status === 'disabled' ? 'disabled' : 'active',
      password: '',
    });
    api.userNamespaces(selected.id).then(setNsView).catch(() => setNsView(null));
    api.allNamespaces().then(setNsOptions).catch(() => setNsOptions([]));
    api.userRoles(selected.id).then(setUserRoles).catch(() => setUserRoles([]));
    api.roles().then(setAllRoles).catch(() => setAllRoles([]));
  }, [selected]);
  useEffect(() => {
    setNsDraft(nsView?.namespaces ?? []);
  }, [nsView]);
  // server-side pagination + search (backend: page/pageSize/search, cap 100)
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<'' | 'ad' | 'local'>('');
  const PAGE_SIZE = 20;

  // directory sync modal — status loads lazily on open, not on page mount
  // (the API call needs the DC reachable and most sessions never sync)
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<AdSyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);

  // bulk selection — checked rows + the bulk-actions modal
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);

  // create-user form (local users: source=local, permanent password)
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ username: '', password: '', email: '', displayName: '' });
  const [formError, setFormError] = useState<string | null>(null);

  // admin edit form (full edit for local users; status only for AD users)
  const [editForm, setEditForm] = useState({
    username: '',
    email: '',
    displayName: '',
    status: 'active' as 'active' | 'disabled',
    password: '',
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  const load = useCallback(
    async (opts?: { page?: number; search?: string; source?: '' | 'ad' | 'local' }) => {
      try {
        const p = opts?.page ?? page;
        const s = opts?.search ?? search;
        const src = opts?.source ?? source;
        const res = await api.users({
          page: p,
          pageSize: PAGE_SIZE,
          search: s,
          ...(src ? { source: src } : {}),
        });
        setUsers(res.items);
        setTotalCount(res.totalCount);
        setPage(p);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [page, search, source],
  );

  const loadSyncStatus = useCallback(async () => {
    await api
      .adSyncStatus()
      .then(setSyncStatus)
      .catch(() => setSyncStatus(null)); // sync card is optional (dev mode has no DC)
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // sync status is fetched only while the modal is open (and re-fetched
  // after a run); failures degrade to the not-available hint
  useEffect(() => {
    if (!syncOpen) return;
    void loadSyncStatus();
  }, [syncOpen, loadSyncStatus]);

  // debounced search: reset to page 1 and reload 300ms after typing stops
  useEffect(() => {
    const t = setTimeout(() => void load({ page: 1, search }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const pageCount = Math.max(Math.ceil(totalCount / PAGE_SIZE), 1);

  async function runSync() {
    setSyncing(true);
    try {
      const s = await api.syncAd();
      toast(
        `synced ${s.totalInDirectory} directory users — ${s.created} new, ${s.updated} updated, ` +
          `${s.disabled} disabled, ${s.reenabled} re-enabled` +
          (s.groupsCreated ? `, ${s.groupsCreated} new AD group(s)` : '') +
          (s.skipped ? `, ${s.skipped} skipped` : ''),
        'ok',
      );
      if (s.skippedReasons.length > 0) {
        toast(
          `skipped: ${s.skippedReasons.slice(0, 3).map((r) => `${r.username} (${r.reason})`).join('; ')}` +
            (s.skippedReasons.length > 3 ? ` … +${s.skippedReasons.length - 3} more` : ''),
          'error',
        );
      }
      setChecked(new Set());
      await Promise.all([load({ page: 1 }), loadSyncStatus()]);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setSyncing(false);
    }
  }

  function toggleChecked(id: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllOnPage() {
    setChecked((prev) => {
      const allChecked = users.length > 0 && users.every((u) => prev.has(u.id));
      const next = new Set(prev);
      for (const u of users) {
        if (allChecked) next.delete(u.id);
        else next.add(u.id);
      }
      return next;
    });
  }

  /** shared post-bulk refresh: clear selection, keep the list fresh */
  function bulkDone() {
    setChecked(new Set());
    setBulkOpen(false);
    void load();
  }

  async function openUser(id: string) {
    setSelected(await api.user(id));
    setGrantKeys([]);
    setCoveredKeys([]);
    setEffective(null);
    // the modal opens showing the CURRENT grant status in the tree:
    // direct admin grants arrive as editable checked keys, role/AD-group
    // ones as locked-on rows (they are managed where they were defined).
    api
      .effectiveClaims(id)
      .then((eff) => {
        setEffective(eff);
        const direct = eff.grants.filter((g) => g.provenance === 'admin').map((g) => g.claimKey);
        const other = eff.grants.filter((g) => g.provenance !== 'admin').map((g) => g.claimKey);
        setGrantKeys(direct);
        setCoveredKeys([...new Set(other)]);
      })
      .catch(() => setEffective(null));
  }

  /** Re-derive grantKeys/coveredKeys from a fresh effective view (shared by
   *  grant + revoke so the tree always reflects the server). */
  function seedFromEffective(eff: EffectiveClaimsView | null) {
    if (eff) {
      setEffective(eff);
      setGrantKeys(eff.grants.filter((g) => g.provenance === 'admin').map((g) => g.claimKey));
      setCoveredKeys([...new Set(eff.grants.filter((g) => g.provenance !== 'admin').map((g) => g.claimKey))]);
    }
  }

  /** Grants every staged key; the IdP re-checks each against the catalog.
   *  The toast lists what was actually granted — a key the user already
   *  held (skip) is not reported as newly granted. */
  async function grant() {
    if (!selected || grantKeys.length === 0) return;
    setBusy(true);
    try {
      const grantedNow: string[] = [];
      for (const key of grantKeys) {
        await api.grantClaim(selected.id, key);
        grantedNow.push(key);
      }
      toast(`granted ${grantedNow.join(', ')}`, 'ok');
      setGrantKeys([]);
      const eff = await api.effectiveClaims(selected.id).catch(() => null);
      seedFromEffective(eff);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function revoke(key: string) {
    if (!selected) return;
    setBusy(true);
    try {
      await api.revokeClaim(selected.id, key);
      toast(`revoked ${key}`, 'ok');
      const eff = await api.effectiveClaims(selected.id).catch(() => null);
      if (eff) {
        seedFromEffective(eff);
      } else {
        setGrantKeys((keys) => keys.filter((k) => k !== key));
      }
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  /** Namespaces save — refresh BOTH views of memberships: the memberships
   *  panel (nsView) and the modal's `selected` — role eligibility is
   *  evaluated from selected.namespaces, so it must follow the save. */
  function saveNamespaces() {
    if (!selected) return;
    setNsBusy(true);
    api
      .userSetNamespaces(selected.id, nsDraft)
      .then((r) => {
        toast(`namespaces: +${r.added.length} −${r.removed.length}`, 'ok');
        return Promise.all([api.userNamespaces(selected.id), api.user(selected.id)]);
      })
      .then(([view, user]) => {
        setNsView(view);
        setSelected(user);
      })
      .catch((e) => toast(String(e), 'error'))
      .finally(() => setNsBusy(false));
  }

  /** Toggle one namespace membership's active/disabled status. */
  function setNamespaceStatus(service: string, status: 'active' | 'disabled') {
    if (!selected) return;
    setNsBusy(true);
    api
      .userSetNamespaceStatus(selected.id, service, status)
      .then(() => {
        toast(`${service} ${status}`, 'ok');
        return Promise.all([api.userNamespaces(selected.id), api.user(selected.id)]);
      })
      .then(([view, user]) => {
        setNsView(view);
        setSelected(user);
      })
      .catch((e) => toast(String(e), 'error'))
      .finally(() => setNsBusy(false));
  }

  /** Apply one status to every namespace the user currently holds. */
  function setAllNamespaceStatuses(status: 'active' | 'disabled') {
    if (!selected) return;
    const services = nsView?.namespaces ?? [];
    if (services.length === 0) return;
    setNsBusy(true);
    const statuses = Object.fromEntries(services.map((s) => [s, status])) as Record<
      string,
      'active' | 'disabled'
    >;
    api
      .userSetNamespaces(selected.id, services, statuses)
      .then(() => {
        toast(`all namespaces ${status}`, 'ok');
        return Promise.all([api.userNamespaces(selected.id), api.user(selected.id)]);
      })
      .then(([view, user]) => {
        setNsView(view);
        setSelected(user);
      })
      .catch((e) => toast(String(e), 'error'))
      .finally(() => setNsBusy(false));
  }

  /** Role assign/unassign from the modal; refresh held rows + effective. */
  function toggleRole(r: RoleView, held: boolean) {
    if (!selected) return;
    setRoleBusy(true);
    const done = held
      ? api.unassignRole(r.id, selected.id).then(() => `${r.name} removed — direct grants untouched`)
      : api
          .assignRole(r.id, [selected.id])
          .then(
            (res) =>
              res.assigned > 0
                ? `${r.name} assigned — keys travel in the next token`
                : `skipped: ${res.skipped[0]?.reason ?? 'unknown'}`,
          );
    done
      .then((msg) => {
        toast(msg, 'ok');
        return Promise.all([api.userRoles(selected.id), api.effectiveClaims(selected.id)]);
      })
      .then(([ubs, eff]) => {
        setUserRoles(ubs);
        seedFromEffective(eff);
      })
      .catch((e) => toast(String(e), 'error'))
      .finally(() => setRoleBusy(false));
  }

  function revokeAllSessions() {
    if (!selected) return;
    api
      .revokeAllSessions(selected.id)
      .then(() => toast('all sessions revoked — every device logged out', 'ok'))
      .catch((e) => toast(String(e), 'error'));
  }

  async function createUser() {
    // mirror the IdP's UserCreateLocalDto rules for a fast error message
    const username = form.username.trim();
    const password = form.password;
    const email = form.email.trim();
    setFormError(null);
    if (username.length < 3 || username.length > 100) {
      setFormError('username must be 3–100 characters');
      return;
    }
    if (password.length < 10 || password.length > 128) {
      setFormError('password must be 10–128 characters');
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFormError('email is not a valid address');
      return;
    }
    setBusy(true);
    try {
      const created = await api.createUser({
        username,
        password,
        email: email || undefined,
        displayName: form.displayName.trim() || undefined,
      });
      toast(`user '${created.username}' created — password is permanent until changed here`, 'ok');
      setForm({ username: '', password: '', email: '', displayName: '' });
      setShowCreate(false);
      setSearch('');
      await load({ page: 1, search: '' });
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveUserEdit() {
    if (!selected) return;
    const isLocal = selected.source === 'local';
    const username = editForm.username.trim();
    const email = editForm.email.trim();
    const displayName = editForm.displayName.trim();
    setEditError(null);
    if (isLocal) {
      if (username.length < 3 || username.length > 100) {
        setEditError('username must be 3–100 characters');
        return;
      }
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setEditError('email is not a valid address');
        return;
      }
      if (editForm.password && (editForm.password.length < 10 || editForm.password.length > 128)) {
        setEditError('password must be 10–128 characters');
        return;
      }
    }
    setEditBusy(true);
    try {
      const payload = isLocal
        ? {
            username,
            email: email || null,
            displayName: displayName || null,
            status: editForm.status,
            ...(editForm.password ? { password: editForm.password } : {}),
          }
        : { status: editForm.status };
      const updated = await api.updateUser(selected.id, payload);
      toast(`user '${updated.username}' updated`, 'ok');
      setSelected(updated);
      setEditForm({ ...editForm, password: '' });
      await load();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  }

  const lastRun = syncStatus?.runs[0];
  const allOnPageChecked = users.length > 0 && users.every((u) => checked.has(u.id));

  const userColumns: Column<AdminUser>[] = [
    {
      header: (
        <Checkbox
          size="small"
          checked={allOnPageChecked}
          onChange={toggleAllOnPage}
          slotProps={{ input: { 'aria-label': 'select all on page' } }}
        />
      ),
      cell: (u) => (
        <span onClick={(e) => e.stopPropagation()}>
          <Checkbox
            size="small"
            checked={checked.has(u.id)}
            onChange={() => toggleChecked(u.id)}
            slotProps={{ input: { 'aria-label': `select ${u.username}` } }}
          />
        </span>
      ),
      className: 'w-10',
    },
    { header: 'Username', cell: (u) => <span className="font-medium">{u.username}</span>, sortable: true, sortValue: (u) => u.username },
    { header: 'Source', cell: (u) => u.source, sortable: true, sortValue: (u) => u.source },
    { header: 'Display name', cell: (u) => u.displayName ?? '—', sortable: true, sortValue: (u) => u.displayName },
    {
      header: 'Status',
      sortable: true,
      // Effective status: an AD user the directory reports as disabled is
      // NOT active, whatever the admin-intent column says — the label must
      // say disabled, not "active" + a side badge.
      sortValue: (u) => (u.adEnabled === false ? 'disabled' : u.status),
      cell: (u) => {
        const disabledInAd = u.source === 'ad' && u.adEnabled === false;
        const effective = disabledInAd ? 'disabled' : u.status;
        return (
          <>
            <Chip size="small" color={effective === 'active' ? 'success' : 'default'} variant={effective === 'active' ? 'outlined' : 'filled'} label={effective} />
            {disabledInAd && (
              <Chip size="small" color="error" className="ml-1" label="disabled in AD" />
            )}
          </>
        );
      },
    },
  ];

  return (
    <section className="flex flex-col gap-3">
      <PageHeader
        title="Users"
        filters={
          <>
            <TextField
              size="small"
              sx={{ width: 200 }}
              placeholder="search username / email / name"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              slotProps={{ input: { 'aria-label': 'search users' } }}
            />
            {search && (
              <Button variant="text" size="small" onClick={() => setSearch('')}>
                clear
              </Button>
            )}
            <ToggleButtonGroup
              size="small"
              exclusive
              value={source}
              onChange={(_, value: '' | 'ad' | 'local' | null) => {
                const next = value ?? '';
                setSource(next);
                setChecked(new Set());
                void load({ page: 1, source: next });
              }}
              aria-label="filter by source"
            >
              {([['', 'All'], ['ad', 'AD'], ['local', 'Local']] as const).map(([value, label]) => (
                <ToggleButton key={value || 'all'} value={value} aria-pressed={source === value}>
                  {label}
                </ToggleButton>
              ))}
            </ToggleButtonGroup>
          </>
        }
        actions={
          <>
            <Button
              variant="outlined"
              color="primary"
              size="small"
              startIcon={<RefreshCw className="size-4" aria-hidden />}
              onClick={() => setSyncOpen(true)}
            >
              Directory sync
            </Button>
            <Button
              variant="contained"
              color="secondary"
              size="small"
              onClick={() => { setShowCreate(true); setFormError(null); }}
            >
              + Create user
            </Button>
          </>
        }
      />
      {error && (
        <p className="error" role="alert">
          {error}{' '}
          <IconButton aria-label="dismiss error" size="small" onClick={() => setError(null)}>
            <span aria-hidden>×</span>
          </IconButton>
        </p>
      )}

      {syncOpen && (
        <Modal
          title="Directory sync"
          description="imports the whole domain so you can grant claims before a user's first login"
          onClose={() => setSyncOpen(false)}
        >
          {syncStatus === null ? (
            <p className="hint">directory sync not available (dev mode or no domain controller configured)</p>
          ) : (
            <>
              <p className="meta">
                {lastRun
                  ? `last sync ${new Date(lastRun.startedAt).toLocaleString()} — ${lastRun.status}` +
                    (lastRun.status === 'success'
                      ? ` · ${lastRun.created} new · ${lastRun.updated} updated · ${lastRun.disabled} disabled`
                      : '')
                  : 'never synced'}
                {' · '}
                {syncStatus.adUsers} AD users imported
              </p>
              {lastRun?.error && (
                <Alert severity="error" role="alert">
                  {lastRun.error}
                </Alert>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="contained"
                  size="small"
                  disabled={syncing || syncStatus.running}
                  onClick={() => void runSync()}
                >
                  Sync from AD
                </Button>
                <span className="hint">
                  imported users carry their AD state — a row disabled in the directory is refused at login
                </span>
              </div>
            </>
          )}
        </Modal>
      )}

      {/* relative anchor so the floating selection bar sticks to the grid */}
      <div className="relative">
        <DataTable
          columns={userColumns}
          rows={users}
          rowKey={(u) => u.id}
          rowClassName={(u) => (selected?.id === u.id ? 'bg-primary/10 cursor-pointer' : 'cursor-pointer')}
          onRowClick={(u) => void openUser(u.id)}
          error={error}
          emptyTitle={search ? `no users match "${search}"` : 'no users'}
          footer={
            <div className="flex flex-wrap items-center gap-2" role="navigation" aria-label="users pagination">
              <span className="meta">{totalCount} total</span>
              <span className="meta">·</span>
              <Button size="small" disabled={page <= 1} onClick={() => void load({ page: page - 1 })}>
                « prev
              </Button>
              <span className="meta">page {page} / {pageCount}</span>
              <Button size="small" disabled={page >= pageCount} onClick={() => void load({ page: page + 1 })}>
                next »
              </Button>
            </div>
          }
          aria-label="users"
        />

        {/* Floating selection bar: replaces the stacked bulk panel below the
            grid. Opens the bulk-actions modal; selection survives until
            cleared, applied, or a filter change resets it. */}
        {checked.size > 0 && !bulkOpen && (
          <div
            className="sticky bottom-4 z-20 mx-auto flex w-fit items-center gap-3 rounded-box border border-base-300 bg-base-100 px-4 py-2 shadow-lg"
            role="region"
            aria-label="bulk actions bar"
          >
            <Chip size="small" color="primary" label={`${checked.size} selected`} />
            <Button variant="contained" size="small" onClick={() => setBulkOpen(true)}>
              Bulk actions
            </Button>
            <Button variant="text" size="small" onClick={() => setChecked(new Set())}>
              clear
            </Button>
          </div>
        )}
      </div>

      {selected && (
        <UserDetailModal
          user={selected}
          effective={effective}
          grantKeys={grantKeys}
          coveredKeys={coveredKeys}
          nsView={nsView}
          nsDraft={nsDraft}
          nsOptions={nsOptions}
          nsBusy={nsBusy}
          userRoles={userRoles}
          allRoles={allRoles}
          roleBusy={roleBusy}
          busy={busy}
          editForm={editForm}
          editError={editError}
          editBusy={editBusy}
          onClose={() => setSelected(null)}
          onGrantKeysChange={setGrantKeys}
          onGrant={() => void grant()}
          onRevoke={(k) => void revoke(k)}
          onNsDraftChange={setNsDraft}
          onNsSave={saveNamespaces}
          onNsStatusChange={setNamespaceStatus}
          onNsStatusAll={setAllNamespaceStatuses}
          onRoleToggle={toggleRole}
          onRevokeAllSessions={revokeAllSessions}
          onEditFormChange={setEditForm}
          onEditSave={() => void saveUserEdit()}
        />
      )}

      {bulkOpen && checked.size > 0 && (
        <BulkActionsModal
          userIds={[...checked]}
          onDone={bulkDone}
          onClose={() => setBulkOpen(false)}
        />
      )}

      {showCreate && (
        <Modal
          title="Create local user"
          description="local (non-AD) account — the password is permanent until an admin changes it"
          onClose={() => setShowCreate(false)}
        >
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => { e.preventDefault(); void createUser(); }}
            aria-label="create user"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label="Username *"
                size="small"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="jsmith"
                slotProps={{ input: { autoComplete: 'off' } }}
                required
              />
              <TextField
                label="Password *"
                size="small"
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="10+ characters"
                slotProps={{ input: { autoComplete: 'new-password' } }}
                required
              />
              <TextField
                label="Email"
                size="small"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="jsmith@corp.local"
                slotProps={{ input: { autoComplete: 'off' } }}
              />
              <TextField
                label="Display name"
                size="small"
                value={form.displayName}
                onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                placeholder="John Smith"
                slotProps={{ input: { autoComplete: 'off' } }}
              />
            </div>
            {formError && (
              <Alert severity="error" role="alert">
                {formError}
              </Alert>
            )}
            <div className="form-actions">
              <Button variant="contained" size="small" type="submit" disabled={busy || !form.username.trim() || !form.password}>
                Create user
              </Button>
              <Button variant="text" size="small" type="button" onClick={() => setShowCreate(false)}>
                cancel
              </Button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
