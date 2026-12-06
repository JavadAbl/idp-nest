import { useCallback, useEffect, useState } from 'react';
import {
  Laptop,
  Loader2,
  ShieldOff,
  Users,
} from 'lucide-react';
import { api, type OnlineUserGroup } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { Modal } from '../components/Modal.js';

/**
 * Sessions (docs/05): who is online now, as a two-level view —
 *  1. a table of users that have active sessions (select a row),
 *  2. the selected user's sessions in a large modal, each revocable alone.
 *
 * "Revoke all access" sweeps the user's token families: every refresh
 * token dies, the shared deny-list is written and back-channel logout is
 * pushed — services die within propagation delay.
 */

/** The API now parses Session.clientIds into a real array; keep tolerance
 *  for the old JSON-string payloads so a stale backend can't crash the page. */
function clientList(raw: string[] | string | null | undefined): string[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}
export function SessionsPage() {
  const { toast } = useToast();
  const [groups, setGroups] = useState<OnlineUserGroup[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const next = await api.onlineSessions();
      setGroups(next);
      // Drop a selection whose user went offline (revoked / expired).
      setSelectedId((cur) => (cur && next.some((g) => g.userId === cur) ? cur : null));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000); // live-ish view
    return () => clearInterval(t);
  }, [load]);

  const selected = groups.find((g) => g.userId === selectedId) ?? null;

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

  /** "Revoke all access": sweeps the user's token families (docs/05) —
   *  refresh fails, deny-list written, back-channel logout pushed. */
  async function revokeAllAccess(group: OnlineUserGroup) {
    if (
      !window.confirm(
        `Revoke ALL access of ${group.username} (${group.sessionCount} session${group.sessionCount === 1 ? '' : 's'})?\n` +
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

  const totalSessions = groups.reduce((n, g) => n + g.sessionCount, 0);

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold flex items-center gap-2">
        Online sessions
        <span className="badge badge-ghost badge-sm">{groups.length} user{groups.length === 1 ? '' : 's'} · {totalSessions} session{totalSessions === 1 ? '' : 's'}</span>
        <button className="btn btn-ghost btn-xs" onClick={() => void load()}>refresh</button>
      </h2>
      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}

      {/* Level 1 — users that have sessions. Select a row to see theirs. */}
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>User</th>
              <th>Display name</th>
              <th>Sessions</th>
              <th>Last activity</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr
                key={g.userId}
                className={selectedId === g.userId ? 'bg-primary/10 hover cursor-pointer' : 'hover cursor-pointer'}
                onClick={() => setSelectedId(g.userId)}
              >
                <td className="font-medium">
                  <span className="flex items-center gap-2">
                    <Users className="size-4 text-base-content/40" aria-hidden />
                    {g.username}
                  </span>
                </td>
                <td>{g.displayName ?? '—'}</td>
                <td>
                  <span className="badge badge-sm badge-neutral">{g.sessionCount}</span>
                </td>
                <td>{g.lastActivityAt ? new Date(g.lastActivityAt).toLocaleString() : '—'}</td>
                <td onClick={(e) => e.stopPropagation()}>
                  <button
                    className="btn btn-error btn-outline btn-xs"
                    disabled={busy}
                    onClick={() => void revokeAllAccess(g)}
                    title="Sweep this user's token families — every device logged out"
                  >
                    Revoke all access
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loading && (
        <p className="meta flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" aria-hidden /> loading sessions…
        </p>
      )}
      {!loading && groups.length === 0 && <p className="meta">no active sessions</p>}

      {/* Level 2 — the selected user's sessions, in a large modal. The 10s
          polling keeps the modal's data live; the selection auto-drops when
          the user goes offline, which unmounts the modal too. */}
      {selected && (
        <Modal
          title={selected.username}
          description={`${selected.sessionCount} session${selected.sessionCount === 1 ? '' : 's'}${selected.displayName ? ` · ${selected.displayName}` : ''}`}
          size="xl"
          onClose={() => setSelectedId(null)}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="meta flex items-center gap-1.5">
              <Laptop className="size-4" aria-hidden /> active sessions
            </p>
            <button
              className="btn btn-error btn-outline btn-xs"
              disabled={busy}
              onClick={() => void revokeAllAccess(selected)}
              title="Sweep this user's token families — every device logged out"
            >
              Revoke all access
            </button>
          </div>
          <div className="overflow-x-auto rounded-box border border-base-300">
            <table className="table table-sm">
              <thead>
                <tr>
                  <th>Session</th>
                  <th>Clients</th>
                  <th>IP</th>
                  <th>Device</th>
                  <th>Started</th>
                  <th>Last refresh</th>
                  <th>Expires</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {selected.sessions.map((s) => (
                  <tr key={s.id} className="hover">
                    <td>
                      <code className="kbd kbd-sm">{s.id.slice(0, 10)}…</code>
                    </td>
                    <td>
                      {clientList(s.clientIds).length > 0 ? (
                        <span className="flex flex-wrap gap-1">
                          {clientList(s.clientIds).map((c) => (
                            <span key={c} className="badge badge-ghost badge-sm">{c}</span>
                          ))}
                        </span>
                      ) : '—'}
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
          <p className="hint flex items-center gap-1.5">
            <ShieldOff className="size-3.5" aria-hidden />
            Revoking writes the shared deny-list and fires the broker event — services drop the user within propagation delay.
          </p>
        </Modal>
      )}
    </section>
  );
}
