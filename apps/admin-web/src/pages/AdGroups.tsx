import { useCallback, useEffect, useState } from 'react';
import { api, type AdGroupMember, type AdGroupView, type RoleView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { ClaimTreePicker } from '../components/ClaimTreePicker.js';
import { PageHeader } from '../components/PageHeader.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Modal } from '../components/Modal.js';
import { StatusBadge } from '../components/StatusBadge.js';
import {
  Alert,
  Button,
  Checkbox,
  Chip,
  IconButton,
  MenuItem,
  Paper,
  Select,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
} from '@mui/material';

/**
 * AD Groups (docs/03): directory security groups the admin can assign
 * namespaces, roles, and claims to. Groups are auto-provisioned from the
 * directory (memberOf at AD login and directory sync) — like users, they
 * appear automatically and never need to be added by hand.
 * Membership comes from `memberOf`; a group's assignments apply to every
 * member at their next login (and on sync for users whose membership changed).
 * Disabling a group turns its rules off — it never blocks login.
 *
 * Anything a group grants is tagged 'group-rule'; admin/manual assignments
 * are never touched, and leaving the group (or disabling it) removes only
 * the group-derived rows.
 */
export function AdGroupsPage() {
  const { toast } = useToast();
  const [groups, setGroups] = useState<AdGroupView[]>([]);
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // edit modal
  const [editing, setEditing] = useState<AdGroupView | null>(null);
  const [editForm, setEditForm] = useState<{
    status: 'active' | 'disabled';
    namespaces: string[];
    roleIds: string[];
    claimKeys: string[];
  }>({ status: 'active', namespaces: [], roleIds: [], claimKeys: [] });
  const [editError, setEditError] = useState<string | null>(null);

  // members modal
  const [viewing, setViewing] = useState<AdGroupView | null>(null);
  const [members, setMembers] = useState<AdGroupMember[]>([]);
  const [membersBusy, setMembersBusy] = useState(false);

  // delete confirm
  const [deleting, setDeleting] = useState<AdGroupView | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, roleList] = await Promise.all([api.adGroups(), api.roles()]);
      setGroups(list.groups);
      setRoles(roleList);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    api
      .allNamespaces()
      .then(setNamespaces)
      .catch(() => setNamespaces([]));
  }, [load]);

  async function syncFromAd() {
    setSyncing(true);
    try {
      const s = await api.syncAd();
      toast(
        `synced ${s.totalInDirectory} directory users — ${s.created} new, ${s.updated} updated, ` +
          `${s.groupsCreated} new AD group(s), ${s.groupsUpdated} membership update(s)` +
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
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setSyncing(false);
    }
  }

  function openEdit(g: AdGroupView) {    setEditing(g);
    setEditForm({
      status: g.status,
      namespaces: [...g.namespaces],
      roleIds: g.roles.map((r) => r.id),
      claimKeys: [...g.claims],
    });
    setEditError(null);
  }

  async function saveEdit() {
    if (!editing) return;
    setBusy(true);
    setEditError(null);
    try {
      await api.updateAdGroup(editing.id, {
        status: editForm.status,
        namespaces: editForm.namespaces,
        roleIds: editForm.roleIds,
        claimKeys: editForm.claimKeys,
      });
      toast('AD group saved — applies to members at their next AD login', 'ok');
      setEditing(null);
      await load();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleStatus(g: AdGroupView) {
    setBusy(true);
    try {
      const next = g.status === 'active' ? 'disabled' : 'active';
      await api.updateAdGroup(g.id, { status: next });
      toast(next === 'active' ? 'group enabled' : 'group disabled — its rules stop applying at next login', 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeGroup(g: AdGroupView) {
    setBusy(true);
    try {
      await api.deleteAdGroup(g.id);
      toast('AD group configuration deleted', 'ok');
      setDeleting(null);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function openMembers(g: AdGroupView) {
    setViewing(g);
    setMembersBusy(true);
    setMembers([]);
    try {
      const view = await api.adGroupMembers(g.id);
      setMembers(view.members);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setMembersBusy(false);
    }
  }

  function toggleNamespace(ns: string) {
    setEditForm((prev) => ({
      ...prev,
      namespaces: prev.namespaces.includes(ns)
        ? prev.namespaces.filter((s) => s !== ns)
        : [...prev.namespaces, ns].sort(),
    }));
  }

  function toggleRole(roleId: string) {
    setEditForm((prev) => ({
      ...prev,
      roleIds: prev.roleIds.includes(roleId)
        ? prev.roleIds.filter((id) => id !== roleId)
        : [...prev.roleIds, roleId],
    }));
  }

  const columns: Column<AdGroupView>[] = [
    {
      header: 'AD group',
      cell: (g) => (
        <div className="min-w-0">
          <code className="kbd kbd-sm">{g.groupName}</code>
          <p className="hint mt-0.5 font-mono">{g.groupKey}</p>
        </div>
      ),
    },
    {
      header: 'Status',
      cell: (g) => (
        <StatusBadge
          status={g.status}
          title={g.status === 'active' ? 'rules apply to members' : 'rules are off — members are not blocked from logging in'}
        />
      ),
    },
    {
      header: 'Namespaces',
      cell: (g) =>
        g.namespaces.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {g.namespaces.map((n) => (
              <Chip key={n} size="small" variant="outlined" className="font-mono" label={n} />
            ))}
          </span>
        ) : (
          <span className="hint opacity-50">none</span>
        ),
    },
    {
      header: 'Roles',
      cell: (g) =>
        g.roles.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {g.roles.map((r) => (
              <Chip key={r.id} size="small" color="primary" variant="outlined" label={r.name} />
            ))}
          </span>
        ) : (
          <span className="hint opacity-50">none</span>
        ),
    },
    {
      header: 'Claims',
      cell: (g) =>
        g.claims.length > 0 ? (
          <span className="flex max-w-md flex-wrap gap-1">
            {g.claims.map((k) => (
              <Chip key={k} size="small" variant="outlined" className="font-mono" label={k} />
            ))}
          </span>
        ) : (
          <span className="hint opacity-50">none</span>
        ),
    },
    {
      header: 'Members',
      cell: (g) => <span className="hint">{g.memberCount} user(s)</span>,
    },
    {
      header: null,
      cell: (g) => (
        <div className="flex justify-end gap-1">
          <Button variant="text" size="small" onClick={() => openEdit(g)} aria-label={`edit ${g.groupName}`}>
            edit
          </Button>
          <Button variant="text" size="small" onClick={() => void openMembers(g)} aria-label={`members ${g.groupName}`}>
            members
          </Button>
          <Button
            variant="text"
            size="small"
            disabled={busy}
            onClick={() => void toggleStatus(g)}
            aria-label={`${g.status === 'active' ? 'disable' : 'enable'} ${g.groupName}`}
          >
            {g.status === 'active' ? 'disable' : 'enable'}
          </Button>
          <Button
            variant="text"
            color="error"
            size="small"
            disabled={busy}
            onClick={() => setDeleting(g)}
            aria-label={`delete ${g.groupName}`}
          >
            delete
          </Button>
        </div>
      ),
      className: 'text-right',
    },
  ];

  return (
    <section className="flex flex-col gap-3">
      <PageHeader
        title="AD Groups"
        actions={
          <Button
            variant="contained"
            color="secondary"
            size="small"
            disabled={syncing || busy}
            onClick={() => void syncFromAd()}
          >
            {syncing ? 'Syncing…' : 'Sync from AD'}
          </Button>
        }
      />

      <p className="hint">
        AD groups are created automatically from <code className="kbd kbd-sm">memberOf</code> at AD login and directory
        sync — no manual setup needed. A group&apos;s namespaces, roles, and claims inherit to its members at their
        next AD login (and on sync when membership changes). Disabling a group turns its rules off; it never blocks
        login.
      </p>

      {error && (
        <p className="error" role="alert">
          {error}{' '}
          <IconButton aria-label="dismiss error" size="small" onClick={() => setError(null)}>
            <span aria-hidden>×</span>
          </IconButton>
        </p>
      )}

      <DataTable
        columns={columns}
        rows={groups}
        rowKey={(g) => g.id}
        emptyTitle="no AD groups yet"
        emptyHint="groups appear automatically after the next directory sync or AD login"
        aria-label="AD groups"
      />

      {editing && (
        <Modal
          title={`Edit ${editing.groupName}`}
          description="applies to members at their next AD login (and on sync when membership changes)"
          size="lg"
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button variant="contained" size="small" disabled={busy} onClick={() => void saveEdit()}>
                Save
              </Button>
              <Button variant="text" size="small" onClick={() => setEditing(null)}>
                cancel
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <Select
              size="small"
              value={editForm.status}
              onChange={(e) => setEditForm({ ...editForm, status: e.target.value as 'active' | 'disabled' })}
              aria-label="group status"
              sx={{ minWidth: 180 }}
            >
              <MenuItem value="active">active — rules apply</MenuItem>
              <MenuItem value="disabled">disabled — rules off (login not blocked)</MenuItem>
            </Select>

            <div>
              <p className="label-text mb-1">Namespaces</p>
              <div className="flex flex-wrap gap-1">
                {namespaces.map((ns) => {
                  const on = editForm.namespaces.includes(ns);
                  return (
                    <Button
                      key={ns}
                      variant={on ? 'contained' : 'outlined'}
                      size="small"
                      disabled={busy}
                      aria-label={`${on ? 'remove namespace' : 'assign namespace'} ${ns}`}
                      onClick={() => toggleNamespace(ns)}
                    >
                      {ns}
                    </Button>
                  );
                })}
                {namespaces.length === 0 && <span className="hint">no registered namespaces</span>}
              </div>
              <p className="hint mt-1">members hold these namespaces — they can sign in to clients in them</p>
            </div>

            <div>
              <p className="label-text mb-1">Roles</p>
              <div className="flex max-h-40 flex-col gap-1 overflow-y-auto">
                {roles.map((r) => (
                  <label key={r.id} className="flex cursor-pointer items-center gap-2">
                    <Checkbox
                      size="small"
                      checked={editForm.roleIds.includes(r.id)}
                      onChange={() => toggleRole(r.id)}
                      slotProps={{ input: { 'aria-label': `assign role ${r.name}` } }}
                    />
                    <code className="kbd kbd-sm">{r.name}</code>
                    <Chip size="small" variant="outlined" label={r.namespace} />
                    {!editForm.namespaces.includes(r.namespace) && (
                      <Chip size="small" color="warning" label={`needs ${r.namespace} namespace`} />
                    )}
                  </label>
                ))}
                {roles.length === 0 && <span className="hint">no roles defined</span>}
              </div>
              <p className="hint mt-1">a role applies only when the member holds the role&apos;s namespace</p>
            </div>

            <ClaimTreePicker
              label="Direct claims"
              help="claims apply only when the member holds the claim's namespace"
              selected={editForm.claimKeys}
              onChange={(claimKeys) => setEditForm({ ...editForm, claimKeys })}
              maxOpen={1}
            />

            {editError && <Alert severity="error" role="alert">{editError}</Alert>}
          </div>
        </Modal>
      )}

      {viewing && (
        <Modal
          title={`Members of ${viewing.groupName}`}
          description="last-observed AD membership (login or directory sync)"
          size="lg"
          onClose={() => setViewing(null)}
        >
          <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>User</TableCell>
                    <TableCell>Display name</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>Last seen</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {members.map((m) => (
                    <TableRow key={m.id} hover>
                      <TableCell><span className="font-mono">{m.username}</span></TableCell>
                      <TableCell>{m.displayName ?? '—'}</TableCell>
                      <TableCell>
                        <StatusBadge status={m.adEnabled === false ? 'disabled' : m.status} />
                      </TableCell>
                      <TableCell><span className="hint">{new Date(m.seenAt).toLocaleString()}</span></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </Paper>
          {membersBusy && <p className="hint mt-2">loading members…</p>}
          {!membersBusy && members.length === 0 && <p className="hint mt-2">no members observed yet</p>}
        </Modal>
      )}

      {deleting && (
        <Modal
          title={`Delete ${deleting.groupName}?`}
          description="existing group-derived access is removed at members' next AD login (or sync)"
          size="sm"
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button variant="contained" color="error" size="small" disabled={busy} onClick={() => void removeGroup(deleting)}>
                Delete
              </Button>
              <Button variant="text" size="small" onClick={() => setDeleting(null)}>
                cancel
              </Button>
            </>
          }
        >
          <p className="hint">
            Members keep any admin-assigned namespaces, roles, and claims. Only group-derived rows are affected.
          </p>
        </Modal>
      )}
    </section>
  );
}

/** Kept for tooling/tests that only need a role name lookup shape. */
export type AdGroupRoleRef = AdGroupView['roles'][number];
