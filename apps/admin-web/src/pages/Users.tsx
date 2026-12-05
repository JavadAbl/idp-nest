import { useCallback, useEffect, useState } from 'react';
import { api, type AdminUser, type EffectiveClaimsView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';

/**
 * Users: list + detail drawer with direct-claim grant/revoke. Grants must
 * reference catalog keys (service[.controller[.action]]) — the IdP rejects
 * anything else, so validate client-side for a fast error message.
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
  const PAGE_SIZE = 20;

  // create-user form (local users: source=local, mustChangePw=true)
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ username: '', password: '', email: '', displayName: '' });
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(
    async (opts?: { page?: number; search?: string }) => {
      try {
        const p = opts?.page ?? page;
        const s = opts?.search ?? search;
        const res = await api.users({ page: p, pageSize: PAGE_SIZE, search: s });
        setUsers(res.items);
        setTotalCount(res.totalCount);
        setPage(p);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [page, search],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // debounced search: reset to page 1 and reload 300ms after typing stops
  useEffect(() => {
    const t = setTimeout(() => void load({ page: 1, search }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const pageCount = Math.max(Math.ceil(totalCount / PAGE_SIZE), 1);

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
        <button onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
          + Create user
        </button>
      </div>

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
            <th>Username</th>
            <th>Source</th>
            <th>Display name</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id} className={selected?.id === u.id ? 'active' : ''} onClick={() => void openUser(u.id)}>
              <td>{u.username}</td>
              <td>{u.source}</td>
              <td>{u.displayName ?? '—'}</td>
              <td>{u.status}</td>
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
