import { useCallback, useEffect, useState } from 'react';
import { api, type AdminUser, type EffectiveClaimsView } from '../api/client.js';

/**
 * Users: list + detail drawer with direct-claim grant/revoke. Grants must
 * reference catalog keys (service[.controller[.action]]) — the IdP rejects
 * anything else, so validate client-side for a fast error message.
 */
export function UsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [selected, setSelected] = useState<AdminUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [claimKey, setClaimKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [effective, setEffective] = useState<EffectiveClaimsView | null>(null);

  const load = useCallback(async () => {
    try {
      const page = await api.users();
      setUsers(page.items);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function openUser(id: string) {
    setSelected(await api.user(id));
    setClaimKey('');
    setNotice(null);
    setEffective(null);
    api.effectiveClaims(id).then(setEffective).catch(() => setEffective(null));
  }

  async function grant() {
    if (!selected || !claimKey.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      await api.grantClaim(selected.id, claimKey.trim());
      setNotice(`granted ${claimKey.trim()}`);
      setClaimKey('');
      setEffective(await api.effectiveClaims(selected.id).catch(() => null));
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Users</h2>
      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError(null)}>×</button>
        </p>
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

      {selected && (
        <div className="drawer">
          <h3>
            {selected.username} <button className="link" onClick={() => setSelected(null)}>close</button>
          </h3>
          <p>
            {selected.email ?? 'no email'} · created {new Date(selected.createdAt).toLocaleDateString()}
          </p>
          {notice && <p className="ok" role="status">{notice}</p>}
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
                  .then(() => setNotice(`revoked ${claimKey.trim()}`))
                  .catch((e) => setError(String(e)))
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
              onClick={() => void api.revokeAllSessions(selected.id).then(() => setNotice('all sessions revoked')).catch((e) => setError(String(e)))}
            >
              Revoke all sessions
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
