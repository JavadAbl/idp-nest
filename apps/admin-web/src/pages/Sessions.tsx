import { useCallback, useEffect, useState } from 'react';
import { api, type OnlineUserGroup } from '../api/client.js';
import { useToast } from '../components/Toasts.js';

/**
 * Sessions: who is online now (registry status=active), grouped by user.
 * Revoking kills the token family, writes the shared deny-list and fires
 * the broker event — services die within propagation delay (docs/05).
 */
export function SessionsPage() {
  const { toast } = useToast();
  const [groups, setGroups] = useState<OnlineUserGroup[]>([]);
  const [error, setError] = useState<string | null>(null);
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
    try {
      await api.revokeSession(sessionId);
      toast(`session ${sessionId.slice(0, 8)}… revoked — deny-list written, services informed`, 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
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
    try {
      await api.revokeAllSessions(group.userId);
      toast(`${group.username}: all ${group.sessionCount} session(s) revoked — every device logged out`, 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold flex items-center gap-2">
        Online sessions
        <button className="btn btn-ghost btn-xs" onClick={() => void load()}>refresh</button>
      </h2>
      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}
      {groups.map((g) => (
        <div key={g.userId} className="card bg-base-100 shadow-sm">
          <div className="card-body p-4 gap-3">
            <h3 className="font-semibold text-lg flex items-center gap-2 flex-wrap">
              {g.username} <span className="meta">({g.sessionCount} session{g.sessionCount === 1 ? '' : 's'})</span>
              <button
                className="btn btn-error btn-outline btn-xs"
                disabled={busy}
                onClick={() => void revokeAll(g)}
                title="Sweep this user's token families — every device logged out"
              >
                Logout everywhere
              </button>
            </h3>
            <div className="overflow-x-auto rounded-box border border-base-300">
              <table className="table table-sm">
                <thead>
                  <tr>
                    <th>Session</th>
                    <th>IP</th>
                    <th>Device</th>
                    <th>Started</th>
                    <th>Last refresh</th>
                    <th>Expires</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {g.sessions.map((s) => (
                    <tr key={s.id} className="hover">
                      <td>
                        <code className="kbd kbd-sm">{s.id.slice(0, 10)}…</code>
                      </td>
                      <td>{s.ip ?? '—'}</td>
                      <td>{s.device ? `${s.device.browser} · ${s.device.os}` : (s.userAgent ?? '—')}</td>
                      <td>{new Date(s.createdAt).toLocaleString()}</td>
                      <td>{s.lastRefreshAt ? new Date(s.lastRefreshAt).toLocaleString() : '—'}</td>
                      <td>{s.expiresAt ? new Date(s.expiresAt).toLocaleDateString() : '—'}</td>
                      <td>
                        <button className="btn btn-error btn-outline btn-xs" disabled={busy} onClick={() => void revoke(s.id)}>
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ))}
      {groups.length === 0 && <p className="meta">no active sessions</p>}
    </section>
  );
}
