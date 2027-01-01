import { useCallback, useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import {
  api,
  type AdGroupMember,
  type AdGroupView,
  type AdminUser,
  type RoleView,
} from '../api/client.js';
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
  TextField,
} from '@mui/material';

/**
 * Groups (docs/03): directory security groups the admin can assign
 * namespaces, roles, and claims to. AD groups are auto-provisioned from the
 * directory (memberOf at AD login and directory sync) — like users, they
 * appear automatically and never need to be added by hand; admins may also
 * create manual LOCAL groups whose names carry a ' (local)' postfix so they
 * can never collide with an AD group CN. Local-group membership is managed
 * here (add/remove users); AD-group membership comes from `memberOf`.
 * A group's assignments apply to every member at their next login (and on
 * sync for users whose AD membership changed, and immediately for local
 * membership changes / rule edits).
 * Disabling a group turns its rules off — it never blocks login.
 *
 * Group claim patterns and role assignments remain independent source rules;
 * users keep overlapping direct and role contributions when a group changes.
 */
export function AdGroupsPage() {
  const { toast } = useToast();
  const PAGE_SIZE = 20;
  const [groups, setGroups] = useState<AdGroupView[]>([]);
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // create local group modal
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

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
  const [viewingSource, setViewingSource] = useState<'ad' | 'local'>('ad');
  const [members, setMembers] = useState<AdGroupMember[]>([]);
  const [membersBusy, setMembersBusy] = useState(false);
  // local-group member picker
  const [memberSearch, setMemberSearch] = useState('');
  const [candidateUsers, setCandidateUsers] = useState<AdminUser[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);

  // delete confirm
  const [deleting, setDeleting] = useState<AdGroupView | null>(null);

  const load = useCallback(async (requestedPage = page) => {
    setLoading(true);
    setError(null);
    try {
      const [list, roleList] = await Promise.all([
        api.adGroups({ page: requestedPage, pageSize: PAGE_SIZE }),
        api.roles(),
      ]);
      const count = list.totalCount ?? list.groups.length;
      const lastPage = Math.max(Math.ceil(count / PAGE_SIZE), 1);
      if (requestedPage > lastPage) {
        setTotalCount(count);
        setPage(lastPage);
        return;
      }
      setGroups(list.groups);
      setTotalCount(count);
      setRoles(roleList);
    } catch (err) {
      setError((err as Error).message);
      setGroups([]);
    } finally {
      setLoading(false);
    }
  }, [page]);

  const pageCount = Math.max(Math.ceil(totalCount / PAGE_SIZE), 1);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api
      .allNamespaces()
      .then(setNamespaces)
      .catch(() => setNamespaces([]));
  }, []);

  async function createLocalGroup() {
    if (!newName.trim()) return;
    setBusy(true);
    setFormError(null);
    try {
      const created = await api.createLocalGroup(newName.trim());
      setNewName('');
      setShowCreate(false);
      toast(`local group '${created.groupName}' created — add members and rules`, 'ok');
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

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

  function openEdit(g: AdGroupView) {
    setEditing(g);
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
      });
      const sameClaims = JSON.stringify([...editing.claims].sort()) === JSON.stringify([...editForm.claimKeys].sort());
      if (!sameClaims) await api.setAdGroupClaims(editing.id, editForm.claimKeys, editing.claims);
      toast(
        editing.source === 'local'
          ? 'local group saved — rules re-applied to its members immediately'
          : 'AD group saved — source rules now apply to observed members',
        'ok',
      );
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
      toast('local group deleted', 'ok');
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
    setViewingSource(g.source);
    setMembersBusy(true);
    setMembers([]);
    setMemberSearch('');
    setCandidateUsers([]);
    try {
      const view = await api.adGroupMembers(g.id);
      setMembers(view.members);
      setViewingSource(view.source ?? g.source);
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setMembersBusy(false);
    }
  }

  // local-group member picker: load candidates on open and on search (debounced)
  useEffect(() => {
    if (!viewing || viewingSource !== 'local') return;
    let cancelled = false;
    setCandidatesLoading(true);
    const t = setTimeout(async () => {
      try {
        const page = await api.users({ pageSize: 50, search: memberSearch });
        if (!cancelled) setCandidateUsers(page.items);
      } catch (err) {
        if (!cancelled) toast((err as Error).message, 'error');
      } finally {
        if (!cancelled) setCandidatesLoading(false);
      }
    }, memberSearch === '' ? 0 : 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewing, viewingSource, memberSearch]);

  async function addMember(g: AdGroupView, userId: string) {
    setBusy(true);
    try {
      await api.addLocalGroupMember(g.id, userId);
      toast('member added — group rules applied immediately', 'ok');
      const view = await api.adGroupMembers(g.id);
      setMembers(view.members);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(g: AdGroupView, userId: string) {
    setBusy(true);
    try {
      await api.removeLocalGroupMember(g.id, userId);
      setMembers((prev) => prev.filter((m) => m.id !== userId));
      toast('member removed — group-derived access reconciled immediately', 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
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
      header: 'Group',
      cell: (g) => (
        <div className="min-w-0">
          <code className="kbd kbd-sm">{g.groupName}</code>
          {g.source === 'local' && (
            <Chip size="small" variant="outlined" className="ml-2" label="local" title="manual group — membership managed here" />
          )}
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
            size="small"
            disabled={busy || g.source !== 'local'}
            onClick={() => setDeleting(g)}
            aria-label={`delete ${g.groupName}`}
            title={g.source === 'ad' ? 'AD groups are provisioned from the directory — disable instead of deleting' : 'delete this local group'}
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
        title="Groups"
        actions={
          <>
            <Button
              variant="outlined"
              color="secondary"
              size="small"
              onClick={() => {
                setShowCreate(true);
                setFormError(null);
                setNewName('');
              }}
            >
              + Local group
            </Button>
            <Button
              variant="contained"
              color="secondary"
              size="small"
              disabled={syncing || busy}
              onClick={() => void syncFromAd()}
            >
              {syncing ? 'Syncing…' : 'Sync from AD'}
            </Button>
          </>
        }
      />

      <p className="hint">
        AD groups are created automatically from <code className="kbd kbd-sm">memberOf</code> at AD login and directory
        sync — no manual setup needed. You can also create <strong>local</strong> groups; their names are postfixed
        with <code className="kbd kbd-sm"> (local)</code> so they never collide with an AD group, and you manage their
        members here. A group&apos;s namespaces, roles, and claims inherit to its members at their next login (and on
        sync when AD membership changes; immediately for local groups). Disabling a group turns its rules off; it
        never blocks login.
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
        busy={loading}
        emptyTitle="no groups yet"
        emptyHint="AD groups appear automatically after the next directory sync or AD login — or create a local group"
        footer={
          <div className="flex flex-wrap items-center gap-2" role="navigation" aria-label="groups pagination">
            <span className="meta">{totalCount} total</span>
            <span className="meta">·</span>
            <Button size="small" disabled={loading || page <= 1} onClick={() => setPage((current) => current - 1)}>
              « prev
            </Button>
            <span className="meta">page {page} / {pageCount}</span>
            <Button
              size="small"
              disabled={loading || page >= pageCount}
              onClick={() => setPage((current) => current + 1)}
            >
              next »
            </Button>
          </div>
        }
        aria-label="AD groups"
      />

      {showCreate && (
        <Modal
          title="Create a local group"
          description="manual group — membership is managed here, not synced from AD"
          size="md"
          onClose={() => {
            setShowCreate(false);
            setFormError(null);
          }}
          footer={
            <>
              <Button variant="contained" size="small" disabled={busy || !newName.trim()} onClick={() => void createLocalGroup()}>
                Create group
              </Button>
              <Button
                variant="text"
                size="small"
                onClick={() => {
                  setShowCreate(false);
                  setFormError(null);
                }}
              >
                cancel
              </Button>
            </>
          }
        >
          <TextField
            label="Group name *"
            size="small"
            fullWidth
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Inventory-Admins"
            helperText="saved as '<name> (local)' — the postfix keeps local groups apart from AD group CNs"
            slotProps={{ input: { autoComplete: 'off' } }}
          />
          {formError && (
            <Alert severity="error" role="alert" sx={{ mt: 2 }}>
              {formError}
            </Alert>
          )}
        </Modal>
      )}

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
          description={
            viewingSource === 'local'
              ? 'manual membership — changes apply to group rules immediately'
              : 'last-observed AD membership (login or directory sync)'
          }
          size="lg"
          onClose={() => setViewing(null)}
        >
          {viewingSource === 'local' && (
            <div className="mb-3">
              <TextField
                type="search"
                size="small"
                fullWidth
                placeholder="search users to add…"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                slotProps={{
                  input: {
                    'aria-label': 'search users to add',
                    startAdornment: <Search className="mx-2 size-4 shrink-0 text-base-content/40" aria-hidden />,
                  },
                }}
              />
              <Paper variant="outlined" className="relative mt-2" sx={{ overflow: 'hidden' }}>
                <TableContainer sx={{ maxHeight: 240 }}>
                  <Table size="small" stickyHeader>
                    <TableHead>
                      <TableRow>
                        <TableCell>User</TableCell>
                        <TableCell>Source</TableCell>
                        <TableCell>Status</TableCell>
                        <TableCell />
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {candidateUsers.map((u) => {
                        const already = members.some((m) => m.id === u.id);
                        return (
                          <TableRow key={u.id} hover>
                            <TableCell><span className="font-mono">{u.username}</span></TableCell>
                            <TableCell><span className="hint">{u.source}</span></TableCell>
                            <TableCell><span className="hint">{u.status}</span></TableCell>
                            <TableCell>
                              {already ? (
                                <span className="hint">member</span>
                              ) : (
                                <Button
                                  variant="text"
                                  size="small"
                                  disabled={busy}
                                  aria-label={`add ${u.username}`}
                                  onClick={() => void addMember(viewing, u.id)}
                                >
                                  add
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </TableContainer>
                {candidatesLoading && <p className="hint p-2">loading users…</p>}
                {!candidatesLoading && candidateUsers.length === 0 && (
                  <p className="hint p-2">no users match</p>
                )}
              </Paper>
            </div>
          )}
          <Paper variant="outlined" sx={{ overflow: 'hidden' }}>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>User</TableCell>
                    <TableCell>Display name</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>{viewingSource === 'local' ? 'Added' : 'Last seen'}</TableCell>
                    {viewingSource === 'local' && <TableCell />}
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
                      {viewingSource === 'local' && (
                        <TableCell>
                          <Button
                            variant="text"
                            color="error"
                            size="small"
                            disabled={busy}
                            aria-label={`remove ${m.username}`}
                            onClick={() => void removeMember(viewing, m.id)}
                          >
                            remove
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </Paper>
          {membersBusy && <p className="hint mt-2">loading members…</p>}
          {!membersBusy && members.length === 0 && <p className="hint mt-2">no members yet</p>}
        </Modal>
      )}

      {deleting && (
        <Modal
          title={`Delete ${deleting.groupName}?`}
          description="group-derived access is removed from its members on the next reconcile"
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
            Members keep their independent direct grants and role assignments. Group rules stay in group sources and apply while the group is active.
          </p>
        </Modal>
      )}
    </section>
  );
}

/** Kept for tooling/tests that only need a role name lookup shape. */
export type AdGroupRoleRef = AdGroupView['roles'][number];
