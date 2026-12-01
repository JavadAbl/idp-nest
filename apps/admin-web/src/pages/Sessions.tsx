import { useCallback, useEffect, useState } from 'react';
import { api, type OnlineUserGroup } from '../api/client.js';

/**
 * Sessions: who is online now (registry status=active), grouped by user.
 * Revoking kills the token family, writes the shared deny-list and fires
 * the broker event — services die within propagation delay (docs/05).
 */
export function SessionsPage() {
  const [groups, setGroups] = useState<OnlineUserGroup[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setGroups(await api.onlineSessions());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000); // live-ish view
    return () => clearInterval(t);
  }, [load]);

  async function revoke(sessionId: string) {
    setBusy(true);
    setNotice(null);
    try {
      await api.revokeSession(sessionId);
      setNotice(`session ${sessionId.slice(0, 8)}… revoked — shared deny-list written, services informed`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /** "Logout everywhere": sweeps the user's token families (docs/05) —
   *  refresh fails, deny-list written, back-channel logout pushed. */
  async function revokeAll(group: OnlineUserGroup) {
    if (
      !window.confirm(
        `Revoke ALL sessions of ${group.username} (${group.sessionCount})?\n` +
          'Every device loses its tokens within seconds.',
      )
    )
      return;
    setBusy(true);
    setNotice(null);
    try {
      await api.revokeAllSessions(group.userId);
      setNotice(`${group.username}: all ${group.sessionCount} session(s) revoked — every device logged out`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>
        Online sessions <button className="link" onClick={() => void load()}>refresh</button>
      </h2>
      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError(null)}>×</button>
        </p>
      )}
      {notice && <p className="ok" role="status">{notice}</p>}
      {groups.map((g) => (
        <div key={g.userId} className="drawer">
          <h3>
            {g.username} <span className="meta">({g.sessionCount} session{g.sessionCount === 1 ? '' : 's'})</span>
            <button
              disabled={busy}
              className="danger"
              style={{ marginLeft: '0.75rem' }}
              onClick={() => void revokeAll(g)}
              title="Sweep this user's token families — every device logged out"
            >
              Logout everywhere
            </button>
          </h3>
          <table>
            <thead>
              <tr>
                <th>Session</th>
                <th>IP</th>
                <th>Device</th>
                <th>Started</th>
                <th>Expires</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {g.sessions.map((s) => (
                <tr key={s.id}>
                  <td>
                    <code>{s.id.slice(0, 10)}…</code>
                  </td>
                  <td>{s.ip ?? '—'}</td>
                  <td>{s.device ?? s.userAgent ?? '—'}</td>
                  <td>{new Date(s.createdAt).toLocaleString()}</td>
                  <td>{s.expiresAt ? new Date(s.expiresAt).toLocaleDateString() : '—'}</td>
                  <td>
                    <button disabled={busy} className="danger" onClick={() => void revoke(s.id)}>
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {groups.length === 0 && <p className="meta">no active sessions</p>}
    </section>
  );
}
