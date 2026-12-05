import { useCallback, useEffect, useState } from 'react';
import {
  api,
  isValidClaimKey,
  type AdminUser,
  type AdSyncStatus,
  type EffectiveClaimsView,
} from '../api/client.js';
import { useToast } from '../components/Toasts.js';

/**
 * Users: list + detail drawer with direct-claim grant/revoke. Grants must
 * reference catalog keys (service[.controller[.action]]) — the IdP rejects
 * anything else, so validate client-side for a fast error message.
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
  const [claimKey, setClaimKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [effective, setEffective] = useState<EffectiveClaimsView | null>(null);
  const { toast } = useToast();
  // server-side pagination + search (backend: page/pageSize/search, cap 100)
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState<'' | 'ad' | 'local'>('');
  const PAGE_SIZE = 20;

  // directory sync card
  const [syncStatus, setSyncStatus] = useState<AdSyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);

  // bulk grant
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkKey, setBulkKey] = useState('');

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

  async function bulkGrant() {
    const key = bulkKey.trim();
    if (checked.size === 0 || !key) return;
    if (!isValidClaimKey(key)) {
      toast(`'${key}' is not a claim key — expected service, service.controller or service.controller.action`, 'error');
      return;
    }
    setBusy(true);
    try {
      const res = await api.bulkGrantClaim([...checked], key);
      toast(
        `granted ${key} to ${res.granted} user(s)` +
          (res.skipped.length ? ` — ${res.skipped.length} skipped` : ''),
        'ok',
      );
      setBulkKey('');
      setChecked(new Set());
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function openUser(id: string) {
    setSelected(await api.user(id));
    setClaimKey('');
    setEffective(null);
    api.effectiveClaims(id).then(setEffective).catch(() => setEffective(null));
  }

  async function grant() {
    if (!selected || !claimKey.trim()) return;
    setBusy(true);
    try {
      await api.grantClaim(selected.id, claimKey.trim());
      toast(`granted ${claimKey.trim()}`, 'ok');
      setClaimKey('');
      setEffective(await api.effectiveClaims(selected.id).catch(() => null));
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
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

  return (
    <section>
      <h2>
        Users{' '}
        <span className="meta">
          {totalCount} total
        </span>
      </h2>
      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError(null)}>×</button>
        </p>
      )}

      <div className="drawer" aria-label="directory sync">
        <h3>Directory</h3>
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
            <div className="row">
              <button disabled={syncing || syncStatus.running} onClick={() => void runSync()}>
                {syncing || syncStatus.running ? 'syncing…' : 'Sync from AD'}
              </button>
              <span className="hint">
                imports the whole domain so you can grant claims before a user&apos;s first login
              </span>
            </div>
          </>
        )}
      </div>

      <div className="row">
        <input
          placeholder="search username / email / name"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="search users"
        />
        {search && (
          <button className="link" onClick={() => setSearch('')}>
            clear
          </button>
        )}
        <span role="group" aria-label="filter by source">
          {([['', 'All'], ['ad', 'AD'], ['local', 'Local']] as const).map(([value, label]) => (
            <button
              key={value || 'all'}
              className={source === value ? '' : 'link'}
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
        </span>
        <button onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
          + Create user
        </button>
      </div>

      {checked.size > 0 && (
        <div className="row" role="region" aria-label="bulk grant">
          <strong>{checked.size} selected</strong>
          <input
            placeholder="claim key for all selected, e.g. inventory or inventory.products"
            value={bulkKey}
            onChange={(e) => setBulkKey(e.target.value)}
            aria-label="bulk claim key"
          />
          <button disabled={busy || !bulkKey.trim()} onClick={() => void bulkGrant()}>
            Grant to selected
          </button>
          <button className="link" onClick={() => setChecked(new Set())}>
            clear selection
          </button>
        </div>
      )}

      {showCreate && (
        <form
          className="drawer"
          onSubmit={(e) => { e.preventDefault(); void createUser(); }}
          aria-label="create user"
        >
          <h3>
            Create local user{' '}
            <button type="button" className="link" onClick={() => setShowCreate(false)}>close</button>
          </h3>
          <p className="hint">
            local (non-AD) account — the user must choose their own password at first login (must-change-password)
          </p>
          <div className="row">
            <label>
              Username *
              <input
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="jsmith"
                autoComplete="off"
                required
                minLength={3}
                maxLength={100}
              />
            </label>
            <label>
              Temporary password *
              <input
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
          </div>
          <div className="row">
            <label>
              Email
              <input
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="jsmith@corp.local"
                autoComplete="off"
              />
            </label>
            <label>
              Display name
              <input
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
          <div className="row">
            <button type="submit" disabled={busy || !form.username.trim() || !form.password}>
              Create user
            </button>
          </div>
        </form>
      )}
      <table>
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                aria-label="select all on page"
                checked={allOnPageChecked}
                onChange={toggleAllOnPage}
              />
            </th>
            <th>Username</th>
            <th>Source</th>
            <th>Display name</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className={selected?.id === u.id ? 'active' : ''} onClick={() => void openUser(u.id)}>
              <td onClick={(e) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  aria-label={`select ${u.username}`}
                  checked={checked.has(u.id)}
                  onChange={() => toggleChecked(u.id)}
                />
              </td>
              <td>{u.username}</td>
              <td>{u.source}</td>
              <td>{u.displayName ?? '—'}</td>
              <td>
                {u.status}
                {u.source === 'ad' && u.adEnabled === false && (
                  <span className="badge badge-catalog-retired"> · disabled in AD</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {users.length === 0 && <p className="meta">{search ? `no users match "${search}"` : 'no users'}</p>}

      <div className="row" role="navigation" aria-label="users pagination">
        <button className="link" disabled={page <= 1} onClick={() => void load({ page: page - 1 })}>
          ‹ prev
        </button>
        <span className="meta">
          page {page} / {pageCount}
        </span>
        <button className="link" disabled={page >= pageCount} onClick={() => void load({ page: page + 1 })}>
          next ›
        </button>
      </div>

      {selected && (
        <div className="drawer">
          <h3>
            {selected.username} <button className="link" onClick={() => setSelected(null)}>close</button>
          </h3>
          <p>
            {selected.email ?? 'no email'} · created {new Date(selected.createdAt).toLocaleDateString()}
          </p>
          <p className="meta">
            {selected.source === 'ad' ? (
              <>
                AD account · objectSid <code>{selected.externalId ?? 'unknown'}</code>
                {selected.adSyncedAt ? ` · last synced ${new Date(selected.adSyncedAt).toLocaleString()}` : ' · not in a sync yet'}
                {selected.adEnabled === false && (
                  <>
                    {' '}
                    <span className="badge badge-catalog-retired">disabled in AD</span>
                  </>
                )}
              </>
            ) : (
              'local account — password managed here'
            )}
          </p>
          <p className="hint">
            direct grants live on the user until revoked — directory group claims are governed by group rules
            (Security page)
          </p>
          <div className="row">
            <input
              placeholder="claim key, e.g. inventory.products.list"
              value={claimKey}
              onChange={(e) => setClaimKey(e.target.value)}
            />
            <button disabled={busy || !claimKey.trim()} onClick={() => void grant()}>Grant</button>
            <button
              className="danger"
              disabled={busy || !claimKey.trim()}
              onClick={() =>
                void api
                  .revokeClaim(selected.id, claimKey.trim())
                  .then(() => {
                    toast(`revoked ${claimKey.trim()}`, 'ok');
                    setClaimKey('');
                    return api.effectiveClaims(selected.id).catch(() => null);
                  })
                  .then((eff) => { if (eff) setEffective(eff); })
                  .catch((e) => toast(String(e), 'error'))
              }
            >
              Revoke this key
            </button>
          </div>
          <p className="hint">keys: service · service.controller · full service.controller.action (must be in the approved catalog)</p>

          <h4>Effective permissions</h4>
          {effective === null ? (
            <p className="hint">loading…</p>
          ) : effective.grants.length === 0 ? (
            <p className="hint">no grants — this user has no claims at their next token</p>
          ) : (
            <table className="compact">
              <thead>
                <tr>
                  <th>Claim</th>
                  <th>Source</th>
                  <th>Catalog</th>
                  <th>Granted by</th>
                </tr>
              </thead>
              <tbody>
                {effective.grants.map((g) => (
                  <tr key={g.claimKey}>
                    <td>
                      <code>{g.claimKey}</code>
                      {g.claimKey.split('.').length < 3 && (
                        <span className="hint"> · wildcard (covers future actions)</span>
                      )}
                    </td>
                    <td>
                      <span className={`badge badge-${g.provenance}`}>
                        {g.provenance === 'group-rule' ? 'AD group' : g.provenance === 'broker' ? g.grantedBy : 'admin'}
                      </span>
                    </td>
                    <td>
                      {g.claimKey.split('.').length < 3 ? (
                        <span className="hint">n/a (namespace)</span>
                      ) : (
                        <span className={`badge badge-catalog-${g.catalogStatus}`}>{g.catalogStatus}</span>
                      )}
                    </td>
                    <td className="hint">{g.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="row">
            <button
              className="danger"
              disabled={busy}
              onClick={() => void api.revokeAllSessions(selected.id).then(() => toast('all sessions revoked — every device logged out', 'ok')).catch((e) => toast(String(e), 'error'))}
            >
              Revoke all sessions
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
