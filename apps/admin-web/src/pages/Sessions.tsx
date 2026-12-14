import { useCallback, useEffect, useState } from 'react';
import {
  Laptop,
  ShieldOff,
  Users,
} from 'lucide-react';
import { Button, Chip, IconButton, Paper, Table, TableBody, TableCell, TableContainer, TableHead, TableRow } from '@mui/material';
import { api, type OnlineUserGroup } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { Modal } from '../components/Modal.js';
import { PageHeader } from '../components/PageHeader.js';
import { DataTable, type Column } from '../components/DataTable.js';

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

  const groupColumns: Column<OnlineUserGroup>[] = [
    {
      header: 'User',
      cell: (g) => (
        <span className="flex items-center gap-2 font-medium">
          <Users className="size-4 text-base-content/40" aria-hidden />
          {g.username}
        </span>
      ),
    },
    { header: 'Display name', cell: (g) => g.displayName ?? '—' },
    { header: 'Sessions', cell: (g) => <Chip size="small" label={g.sessionCount} /> },
    { header: 'Last activity', cell: (g) => (g.lastActivityAt ? new Date(g.lastActivityAt).toLocaleString() : '—'), className: 'whitespace-nowrap' },
    {
      header: null,
      cell: (g) => (
        <Button
          variant="outlined"
          color="error"
          size="small"
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            void revokeAllAccess(g);
          }}
          title="Sweep this user's token families — every device logged out"
        >
          Revoke all access
        </Button>
      ),
      className: 'text-right',
    },
  ];

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Online sessions"
        desc="Who is signed in right now, per user and per session — revocable individually or as a full family sweep."
        actions={
          <>
            <Chip size="small" label={`${groups.length} user${groups.length === 1 ? '' : 's'} · ${totalSessions} session${totalSessions === 1 ? '' : 's'}`} />
            <Button variant="text" size="small" onClick={() => void load()}>refresh</Button>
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

      {/* Level 1 — users that have sessions. Select a row to see theirs. */}
      <DataTable
        columns={groupColumns}
        rows={groups}
        rowKey={(g) => g.userId}
        rowClassName={(g) => (selectedId === g.userId ? 'bg-primary/10 cursor-pointer' : 'cursor-pointer')}
        busy={loading}
        error={error}
        emptyTitle="no active sessions"
        aria-label="online users"
        onRowClick={(g) => setSelectedId(g.userId)}
      />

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
            <Button
              variant="outlined"
              color="error"
              size="small"
              disabled={busy}
              onClick={() => void revokeAllAccess(selected)}
              title="Sweep this user's token families — every device logged out"
            >
              Revoke all access
            </Button>
          </div>
          <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Session</TableCell>
                    <TableCell>Clients</TableCell>
                    <TableCell>IP</TableCell>
                    <TableCell>Device</TableCell>
                    <TableCell>Started</TableCell>
                    <TableCell>Last refresh</TableCell>
                    <TableCell>Expires</TableCell>
                    <TableCell />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {selected.sessions.map((s) => (
                    <TableRow key={s.id} hover>
                      <TableCell>
                        <code className="kbd kbd-sm">{s.id.slice(0, 10)}…</code>
                      </TableCell>
                      <TableCell>
                        {clientList(s.clientIds).length > 0 ? (
                          <span className="flex flex-wrap gap-1">
                            {clientList(s.clientIds).map((c) => (
                              <span key={c} className="badge badge-ghost badge-sm">{c}</span>
                            ))}
                          </span>
                        ) : '—'}
                      </TableCell>
                      <TableCell>{s.ip ?? '—'}</TableCell>
                      <TableCell>{s.device ? `${s.device.browser} · ${s.device.os}` : (s.userAgent ?? '—')}</TableCell>
                      <TableCell>{new Date(s.createdAt).toLocaleString()}</TableCell>
                      <TableCell>{s.lastRefreshAt ? new Date(s.lastRefreshAt).toLocaleString() : '—'}</TableCell>
                      <TableCell>{s.expiresAt ? new Date(s.expiresAt).toLocaleDateString() : '—'}</TableCell>
                      <TableCell>
                        <Button variant="outlined" color="error" size="small" disabled={busy} onClick={() => void revoke(s.id)}>
                          Revoke
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </Paper>
          <p className="hint flex items-center gap-1.5">
            <ShieldOff className="size-3.5" aria-hidden />
            Revoking writes the shared deny-list and fires the broker event — services drop the user within propagation delay.
          </p>
        </Modal>
      )}
    </section>
  );
}
