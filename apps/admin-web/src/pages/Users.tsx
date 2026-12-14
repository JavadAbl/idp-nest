import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type AdminUser,
  type AdSyncStatus,
  type BundleView,
  type EffectiveClaimsView,
  type UserBundleRow,
  type UserNamespacesView,
} from '../api/client.js';
import { useToast } from '../components/Toasts.js';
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
 * and is refused at login even if status is still active.
 */
export function UsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [selected, setSelected] = useState<AdminUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  // keys staged for grant/revoke in the modal — picked in the catalog tree.
  // grantKeys = the user's current DIRECT grants (editable); coveredKeys =
  // everything they hold via bundles/AD-group rules (locked rows in the tree).
  const [grantKeys, setGrantKeys] = useState<string[]>([]);
  const [coveredKeys, setCoveredKeys] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [effective, setEffective] = useState<EffectiveClaimsView | null>(null);
  // Namespace memberships (docs/06): what the selected user currently holds.
  const [nsView, setNsView] = useState<UserNamespacesView | null>(null);
  const [nsDraft, setNsDraft] = useState<string[]>([]);
  const [nsOptions, setNsOptions] = useState<string[]>([]);
  const [nsBusy, setNsBusy] = useState(false);
  // Claim bundles (docs/04): the ones this user holds + the full list for
  // assign/unassign in the modal.
  const [userBundles, setUserBundles] = useState<UserBundleRow[]>([]);
  const [allBundles, setAllBundles] = useState<BundleView[]>([]);
  const [bundleBusy, setBundleBusy] = useState(false);
  const { toast } = useToast();
  // Detail modal opens ⇒ load this user's memberships + the known namespace list.
  useEffect(() => {
    if (!selected) return;
    setNsView(null);
    api.userNamespaces(selected.id).then(setNsView).catch(() => setNsView(null));
    api.allNamespaces().then(setNsOptions).catch(() => setNsOptions([]));
    api.userBundles(selected.id).then(setUserBundles).catch(() => setUserBundles([]));
    api.bundles().then(setAllBundles).catch(() => setAllBundles([]));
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

  // directory sync card
  const [syncStatus, setSyncStatus] = useState<AdSyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);

  // bulk selection — checked rows + the bulk-actions modal
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);

  // create-user form (local users: source=local, mustChangePw=true)
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ username: '', password: '', email: '', displayName: '' });
  const [formError, setFormError] = useState<string | null>(null);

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

  useEffect(() => {
    void loadSyncStatus();
  }, [loadSyncStatus]);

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
    // direct admin grants arrive as editable checked keys, bundle/AD-group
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
   *  panel (nsView) and the modal's `selected` — bundle eligibility is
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

  /** Bundle assign/unassign from the modal; refresh held rows + effective. */
  function toggleBundle(b: BundleView, held: boolean) {
    if (!selected) return;
    setBundleBusy(true);
    const done = held
      ? api.unassignBundle(b.id, selected.id).then(() => `${b.name} removed — direct grants untouched`)
      : api
          .assignBundle(b.id, [selected.id])
          .then(
            (r) =>
              r.assigned > 0
                ? `${b.name} assigned — keys travel in the next token`
                : `skipped: ${r.skipped[0]?.reason ?? 'unknown'}`,
          );
    done
      .then((msg) => {
        toast(msg, 'ok');
        return Promise.all([api.userBundles(selected.id), api.effectiveClaims(selected.id)]);
      })
      .then(([ubs, eff]) => {
        setUserBundles(ubs);
        seedFromEffective(eff);
      })
      .catch((e) => toast(String(e), 'error'))
      .finally(() => setBundleBusy(false));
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
      toast(`user '${created.username}' created — they must set a new password at first login`, 'ok');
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

  const lastRun = syncStatus?.runs[0];
  const allOnPageChecked = users.length > 0 && users.every((u) => checked.has(u.id));

  const userColumns: Column<AdminUser>[] = [
    {
      header: (
        <input
          type="checkbox"
          className="checkbox checkbox-xs"
          aria-label="select all on page"
          checked={allOnPageChecked}
          onChange={toggleAllOnPage}
        />
      ),
      cell: (u) => (
        <span onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            aria-label={`select ${u.username}`}
            checked={checked.has(u.id)}
            onChange={() => toggleChecked(u.id)}
          />
        </span>
      ),
      className: 'w-10',
    },
    { header: 'Username', cell: (u) => <span className="font-medium">{u.username}</span> },
    { header: 'Source', cell: (u) => u.source },
    { header: 'Display name', cell: (u) => u.displayName ?? '—' },
    {
      header: 'Status',
      cell: (u) => (
        <>
          <span className={`badge badge-sm ${u.status === 'active' ? 'badge-success' : 'badge-ghost'}`}>{u.status}</span>
          {u.source === 'ad' && u.adEnabled === false && (
            <span className="badge badge-error badge-sm ml-1">disabled in AD</span>
          )}
        </>
      ),
    },
  ];

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Users"
        desc="Directory identities — grants, bundles, namespaces and effective permissions per user."
        actions={<span className="meta">{totalCount} total</span>}
      />
      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}

      <div className="card bg-base-100 shadow-sm" aria-label="directory sync">
        <div className="card-body p-4 gap-2">
          <h3 className="font-semibold">Directory</h3>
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
                <p className="error" role="alert">
                  {lastRun.error}
                </p>
              )}
              <div className="flex flex-wrap gap-2 items-center">
                <button
                  className="btn btn-primary btn-sm"
                  disabled={syncing || syncStatus.running}
                  onClick={() => void runSync()}
                >
                  {syncing || syncStatus.running ? <span className="loading loading-spinner loading-xs" /> : 'Sync from AD'}
                </button>
                <span className="hint">
                  imports the whole domain so you can grant claims before a user&apos;s first login
                </span>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <input
          className="input input-bordered input-sm w-64"
          placeholder="search username / email / name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="search users"
        />
        {search && (
          <button className="btn btn-ghost btn-xs" onClick={() => setSearch('')}>
            clear
          </button>
        )}
        <div className="join" role="group" aria-label="filter by source">
          {([['', 'All'], ['ad', 'AD'], ['local', 'Local']] as const).map(([value, label]) => (
            <button
              key={value || 'all'}
              className={`join-item btn btn-sm ${source === value ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={source === value}
              onClick={() => {
                setSource(value);
                setChecked(new Set());
                void load({ page: 1, source: value });
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <button
          className="btn btn-secondary btn-sm"
          onClick={() => { setShowCreate(true); setFormError(null); }}
        >
          + Create user
        </button>
      </div>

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
            <div className="join" role="navigation" aria-label="users pagination">
              <button className="join-item btn btn-sm" disabled={page <= 1} onClick={() => void load({ page: page - 1 })}>
                « prev
              </button>
              <button className="join-item btn btn-sm btn-disabled">
                page {page} / {pageCount}
              </button>
              <button className="join-item btn btn-sm" disabled={page >= pageCount} onClick={() => void load({ page: page + 1 })}>
                next »
              </button>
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
            <span className="badge badge-primary badge-sm">{checked.size} selected</span>
            <button className="btn btn-primary btn-sm" onClick={() => setBulkOpen(true)}>
              Bulk actions
            </button>
            <button className="btn btn-ghost btn-xs" onClick={() => setChecked(new Set())}>
              clear
            </button>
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
          userBundles={userBundles}
          allBundles={allBundles}
          bundleBusy={bundleBusy}
          busy={busy}
          onClose={() => setSelected(null)}
          onGrantKeysChange={setGrantKeys}
          onGrant={() => void grant()}
          onRevoke={(k) => void revoke(k)}
          onNsDraftChange={setNsDraft}
          onNsSave={saveNamespaces}
          onBundleToggle={toggleBundle}
          onRevokeAllSessions={revokeAllSessions}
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
          description="local (non-AD) account — the user must choose their own password at first login (must-change-password)"
          onClose={() => setShowCreate(false)}
        >
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => { e.preventDefault(); void createUser(); }}
            aria-label="create user"
          >
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="field">
                <span className="label-text">Username *</span>
                <input
                  className="field-input"
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  placeholder="jsmith"
                  autoComplete="off"
                  required
                  minLength={3}
                  maxLength={100}
                />
              </label>
              <label className="field">
                <span className="label-text">Temporary password *</span>
                <input
                  className="field-input"
                  type="password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                  placeholder="10+ characters"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  maxLength={128}
                />
              </label>
              <label className="field">
                <span className="label-text">Email</span>
                <input
                  className="field-input"
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  placeholder="jsmith@corp.local"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span className="label-text">Display name</span>
                <input
                  className="field-input"
                  value={form.displayName}
                  onChange={(e) => setForm({ ...form, displayName: e.target.value })}
                  placeholder="John Smith"
                  autoComplete="off"
                />
              </label>
            </div>
            {formError && (
              <p className="error" role="alert">
                {formError}
              </p>
            )}
            <div className="form-actions">
              <button className="btn btn-primary btn-sm" type="submit" disabled={busy || !form.username.trim() || !form.password}>
                Create user
              </button>
              <button className="btn btn-ghost btn-sm" type="button" onClick={() => setShowCreate(false)}>
                cancel
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
