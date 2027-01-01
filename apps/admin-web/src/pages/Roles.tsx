import { useCallback, useEffect, useState } from 'react';
import { Search, TriangleAlert } from 'lucide-react';
import { api, type RoleView, type AdminUser } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { ClaimTreePicker } from '../components/ClaimTreePicker.js';
import { PageHeader } from '../components/PageHeader.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Modal } from '../components/Modal.js';
import {
  Alert,
  Button,
  Chip,
  CircularProgress,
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
 * Roles (docs/04): named, reusable collections of claim keys bound to a
 * SINGLE namespace — every key's first segment (an hr-admin role can only
 * carry hr.* claims). Define a curated set once ('hr-editor' →
 * hr.employees.list + update), then assign it to many users — instead of
 * granting each claim per user. A user may hold zero or many roles. The
 * role's keys union with direct, role, and group sources at mint time, so editing a role
 * re-propagates to every holder on their next token.
 *
 * Claim keys are chosen in the catalog tree (ClaimTreePicker), not typed:
 * service and controller rows are wildcard grants, action rows are full
 * leaf keys — the same keys the IdP's grant gate accepts, so the old
 * free-text grammar errors cannot happen here at all.
 *
 * The single-namespace rule drives the flow itself: the create modal picks
 * the NAMESPACE FIRST (a list of the catalog's services), and only that
 * namespace's claims are offered — a cross-namespace role cannot even be
 * assembled here. Editing stays locked to the role's namespace; the
 * server enforces the same contract on every write.
 *
 * Create, edit, assign and delete are all modals (the docs/15 pattern) —
 * nothing stacks under the table or pushes it off-screen.
 */
export function RolesPage() {
  const [roles, setRoles] = useState<RoleView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const [showCreate, setShowCreate] = useState(false);
  // namespace is picked FIRST; claims stay empty until it is chosen
  const [form, setForm] = useState({ name: '', description: '', namespace: '', claims: [] as string[] });
  const [formError, setFormError] = useState<string | null>(null);
  /** services that actually have catalog claims — the namespace list. */
  const [claimNamespaces, setClaimNamespaces] = useState<string[]>([]);

  const [editing, setEditing] = useState<RoleView | null>(null);
  const [editForm, setEditForm] = useState({ name: '', description: '', claims: [] as string[] });
  const [editError, setEditError] = useState<string | null>(null);

  // assign modal: the role being assigned + the loaded user page + search
  const [assigning, setAssigning] = useState<RoleView | null>(null);
  const [assignUsers, setAssignUsers] = useState<AdminUser[]>([]);
  const [assignLoading, setAssignLoading] = useState(false);
  const [assignSearch, setAssignSearch] = useState('');

  // delete confirm modal
  const [deleting, setDeleting] = useState<RoleView | null>(null);

  /**
   * The API exposes no per-role holders list (the role view carries
   * only a count), so the drawer probes each loaded user's roles. Only
   * unprobed users are fetched — a search reload must not re-add a user
   * that was just unassigned in this same drawer.
   */
  const [knownHolders, setKnownHolders] = useState<Set<string>>(new Set());
  const [probed, setProbed] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      setRoles(await api.roles());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  // one catalog fetch feeds the namespace dropdown: only services with
  // claims are offered (an empty namespace could not seed a role anyway)
  useEffect(() => {
    let cancelled = false;
    api
      .catalog()
      .then((tree) => !cancelled && setClaimNamespaces(tree.map((svc) => svc.service).sort()))
      .catch(() => !cancelled && setClaimNamespaces([]));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Claim keys come from the catalog tree (ClaimTreePicker), so they are by
   * construction keys the grant gate accepts: a service box is the `service`
   * wildcard, a controller box is `service.controller`, an action box is the
   * full leaf. The server still re-checks against the catalog — this is the
   * same contract, minus the typing.
   */
  function validClaims(claims: string[], requireClaims = true): string | null {
    if (requireClaims && claims.length === 0) return 'pick at least one claim in the catalog tree';
    // single-namespace rule (docs/04): every key's first segment must be
    // the same — an hr-admin role can only have hr.* claims. Refused here
    // before the round-trip; the server enforces the same contract.
    const namespaces = [...new Set(claims.map((k) => k.split('.')[0]!))];
    if (namespaces.length > 1) {
      return `a role may only hold claims of a single namespace — got ${namespaces.sort().join(', ')}`;
    }
    return null;
  }

  const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,49}$/;
  const NAME_HELP = 'role name: 2-50 chars, start with a letter/digit, then letters/digits/_/- (lowercase)';

  async function createRole() {
    setFormError(null);
    const name = form.name.trim();
    if (!NAME_RE.test(name)) {
      setFormError(NAME_HELP);
      return;
    }
    if (!form.namespace) {
      setFormError('pick the role’s namespace first — then its claims');
      return;
    }
    const claimsErr = validClaims(form.claims);
    if (claimsErr) { setFormError(claimsErr); return; }

    setBusy(true);
    try {
      await api.createRole({ name, claimKeys: form.claims, description: form.description.trim() || undefined });
      toast(`role '${name}' created`, 'ok');
      setForm({ name: '', description: '', namespace: '', claims: [] });
      setShowCreate(false);
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit() {
    if (!editing) return;
    setEditError(null);
    // same gate as create — edit used to lean on the server for this
    if (!NAME_RE.test(editForm.name.trim())) {
      setEditError(NAME_HELP);
      return;
    }
    const claimsErr = validClaims(editForm.claims, false);
    if (claimsErr) { setEditError(claimsErr); return; }
    setBusy(true);
    try {
      await api.updateRole(editing.id, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || null,
      });
      const sameClaims = JSON.stringify([...editing.claims].sort()) === JSON.stringify([...editForm.claims].sort());
      if (!sameClaims) await api.setRoleClaims(editing.id, editForm.claims, editing.claims);
      toast(`role '${editing.name}' updated — holders' next tokens use the new source pattern`, 'ok');
      setEditing(null);
      await load();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(r: RoleView) {
    setBusy(true);
    try {
      await api.deleteRole(r.id);
      toast(`role '${r.name}' deleted`, 'ok');
      setDeleting(null);
      // the assign modal dies with its role
      if (assigning?.id === r.id) setAssigning(null);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  // -- assign modal ---------------------------------------------------

  /** seed holder state for users we haven't probed in this drawer session */
  async function probeHolders(r: RoleView, users: AdminUser[]) {
    const fresh = users.filter((u) => !probed.has(u.id));
    if (fresh.length === 0) return;
    setProbed((prev) => {
      const next = new Set(prev);
      for (const u of fresh) next.add(u.id);
      return next;
    });
    const results = await Promise.allSettled(fresh.map((u) => api.userRoles(u.id)));
    const holders = new Set<string>();
    results.forEach((res, i) => {
      if (res.status === 'fulfilled' && Array.isArray(res.value) && res.value.some((row) => row.id === r.id)) {
        holders.add(fresh[i].id);
      }
    });
    setKnownHolders((prev) => {
      const next = new Set(prev);
      for (const id of holders) next.add(id);
      return next;
    });
  }

  // opening the modal resets the session; the effect below does the loading
  function openAssign(r: RoleView) {
    setAssigning(r);
    setAssignSearch('');
    setAssignUsers([]);
    setKnownHolders(new Set());
    setProbed(new Set());
  }

  // user list (re)loads on open and on every debounced search change —
  // server-side, so it reaches past the first 100 users unlike the old
  // client-side filter
  useEffect(() => {
    if (!assigning) return;
    let cancelled = false;
    setAssignLoading(true);
    const t = setTimeout(async () => {
      try {
        const users = await api.users({ pageSize: 100, search: assignSearch });
        if (cancelled) return;
        setAssignUsers(users.items);
        await probeHolders(assigning, users.items);
      } catch (err) {
        if (!cancelled) toast((err as Error).message, 'error');
      } finally {
        if (!cancelled) setAssignLoading(false);
      }
    }, assignSearch === '' ? 0 : 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assigning, assignSearch]);

  async function assignSelected(r: RoleView, userIds: string[]) {
    if (userIds.length === 0) { toast('select at least one user', 'error'); return; }
    setBusy(true);
    try {
      const res = await api.assignRole(r.id, userIds);
      // the ids that got the role (plus 'already assigned' skips) tell us
      // who holds it — the row flips to 'remove' without another fetch.
      setKnownHolders((prev) => {
        const next = new Set(prev);
        for (const id of res.assignedIds) next.add(id);
        for (const s of res.skipped) if (s.reason === 'already assigned') next.add(s.userId);
        return next;
      });
      toast(`assigned to ${res.assigned} user(s)${res.skipped.length ? `, ${res.skipped.length} skipped` : ''}`, res.assigned > 0 ? 'ok' : 'error');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function unassignOne(r: RoleView, userId: string) {
    setBusy(true);
    try {
      await api.unassignRole(r.id, userId);
      setKnownHolders((prev) => { const next = new Set(prev); next.delete(userId); return next; });
      // allow a later search reload to probe this user again — the row
      // just flipped to 'assign', a stale probe must not flip it back
      setProbed((prev) => { const next = new Set(prev); next.delete(userId); return next; });
      toast(`assignment removed — direct grants untouched`, 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const roleColumns: Column<RoleView>[] = [
    {
      header: 'Role',
      cell: (r) => (
        <div className="min-w-0">
          <code className="kbd kbd-sm">{r.name}</code>
          {r.description && <p className="hint mt-0.5 max-w-xs truncate">{r.description}</p>}
        </div>
      ),
    },
    {
      header: 'Namespace',
      cell: (r) => (
        <Chip size="small" variant="outlined" className="font-mono" label={r.namespace} title="every claim key in the role shares this first segment" />
      ),
    },
    {
      header: 'Claims',
      cell: (r) => (
        <span className="flex max-w-md flex-wrap gap-1">
          {r.claims.map((k) => <Chip key={k} size="small" color="primary" variant="outlined" className="font-mono" label={k} />)}
        </span>
      ),
    },
    {
      header: 'Holders',
      cell: (r) =>
        r.userCount > 0
          ? <span className="hint">{r.userCount} user(s)</span>
          : <span className="hint opacity-50">none</span>,
    },
    { header: 'Updated', cell: (r) => <span className="hint">{new Date(r.updatedAt).toLocaleDateString()}</span> },
    {
      header: null,
      cell: (r) => (
        <div className="flex justify-end gap-1">
          <Button variant="text" size="small" onClick={() => { setEditing(r); setEditForm({ name: r.name, description: r.description ?? '', claims: r.claims }); setEditError(null); }}>edit</Button>
          <Button variant="text" size="small" disabled={busy} onClick={() => openAssign(r)}>assign</Button>
          <Button variant="text" color="error" size="small" disabled={busy} onClick={() => setDeleting(r)}>delete</Button>
        </div>
      ),
      className: 'text-right',
    },
  ];

  return (
    <section className="flex flex-col gap-3">
      <PageHeader
        title="Roles"
        actions={
          <Button variant="contained" color="secondary" size="small" onClick={() => { setForm({ name: '', description: '', namespace: '', claims: [] }); setShowCreate(true); setFormError(null); }}>
            + Create role
          </Button>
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

      {showCreate && (
        <Modal
          title="Create a role"
          description="a named collection of claim keys from ONE namespace — assign it to many users instead of granting each claim per user"
          size="lg"
          onClose={() => { setShowCreate(false); setFormError(null); }}
          footer={
            <>
              <Button variant="contained" size="small" disabled={busy || !form.namespace || !form.name.trim() || form.claims.length === 0} onClick={() => void createRole()}>
                Create role
              </Button>
              <Button variant="text" size="small" onClick={() => { setShowCreate(false); setFormError(null); }}>cancel</Button>
            </>
          }
        >
          <div className="form-grid">
            <TextField
              label="Name *"
              size="small"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="hr-editor"
              slotProps={{ input: { autoComplete: 'off' } }}
              helperText="lowercase letters/digits/_/- — shown on the Users page"
            />
            <TextField
              label="Description"
              size="small"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="HR editor role"
              slotProps={{ input: { autoComplete: 'off' } }}
            />
          </div>

          {/* namespace FIRST — the claims list below only shows its keys.
              Switching namespaces drops any picks: stale keys from another
              namespace must never ride along in the payload. */}
          <Select
            displayEmpty
            size="small"
            value={form.namespace}
            onChange={(e) =>
              setForm((prev) =>
                prev.namespace === e.target.value
                  ? prev
                  : { ...prev, namespace: e.target.value as string, claims: [] },
              )
            }
            aria-label="role namespace"
            sx={{ minWidth: 200 }}
          >
            <MenuItem value="" disabled>
              pick the namespace first…
            </MenuItem>
            {claimNamespaces.map((ns) => (
              <MenuItem key={ns} value={ns}>
                {ns}
              </MenuItem>
            ))}
          </Select>

          {form.namespace ? (
            <ClaimTreePicker
              label={`Claim keys * — ${form.namespace}`}
              help={`picked from the catalog tree, ${form.namespace} only — service/controller rows are wildcards, action rows are exact keys`}
              selected={form.claims}
              onChange={(claims) => setForm({ ...form, claims })}
              namespaceFilter={form.namespace}
              maxOpen={1}
            />
          ) : (
            <p className="hint" data-testid="namespace-first-hint">
              pick the role’s namespace above — then choose its claims from that namespace alone
            </p>
          )}

          {formError && <Alert severity="error" role="alert">{formError}</Alert>}

          <p className="hint">a role holds claims of a single namespace only; the keys union with all user sources at mint time, and editing the role re-propagates to every holder on their next token</p>
        </Modal>
      )}

      <DataTable
        columns={roleColumns}
        rows={roles}
        rowKey={(r) => r.id}
        emptyTitle="no roles — create one, then assign it to users from this page or the Users page"
        aria-label="roles"
      />

      {editing && (
        <Modal
          title={`Edit ${editing.name}`}
          description="edits apply to every holder's next token — already-issued tokens die with their exp/sid"
          size="lg"
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button variant="contained" size="small" disabled={busy || editForm.claims.length === 0} onClick={() => void saveEdit()}>Save</Button>
              <Button variant="text" size="small" onClick={() => setEditing(null)}>cancel</Button>
            </>
          }
        >
          <div className="form-grid">
            <TextField
              label="Name"
              size="small"
              value={editForm.name}
              onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              helperText="renaming keeps assignments — holders see the new name on their next token"
            />
            <TextField
              label="Description"
              size="small"
              value={editForm.description}
              onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
            />
          </div>

          {/* a role's namespace is fixed at creation — editing offers that
              namespace's claims only; a cross-namespace key cannot enter */}
          <Chip size="small" variant="outlined" className="font-mono" label={`namespace: ${editing.namespace}`} title="fixed at creation — every claim key in the role shares this first segment" />
          <ClaimTreePicker
            label={`Claim keys — ${editing.namespace}`}
            help={`edits apply to every holder's next token — ${editing.namespace} claims only; already-issued tokens die with their exp/sid`}
            selected={editForm.claims}
            onChange={(claims) => setEditForm({ ...editForm, claims })}
            namespaceFilter={editing.namespace}
            maxOpen={1}
          />

          {editError && <Alert severity="error" role="alert">{editError}</Alert>}
        </Modal>
      )}

      {assigning && (
        <Modal
          title={`Assign ${assigning.name}`}
          description={`${assigning.claims.length} claim${assigning.claims.length === 1 ? '' : 's'} in namespace ${assigning.namespace} — the keys union with each user's other sources at mint time`}
          size="lg"
          onClose={() => setAssigning(null)}
        >
          <TextField
            type="search"
            size="small"
            fullWidth
            placeholder="search users by username…"
            value={assignSearch}
            onChange={(e) => setAssignSearch(e.target.value)}
            slotProps={{
              input: {
                'aria-label': 'search users',
                startAdornment: <Search className="mx-2 size-4 shrink-0 text-base-content/40" aria-hidden />,
              },
            }}
          />

          <Paper variant="outlined" className="relative" sx={{ overflow: 'hidden' }}>
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>User</TableCell>
                    <TableCell>Source</TableCell>
                    <TableCell>Status</TableCell>
                    <TableCell>Namespaces</TableCell>
                    <TableCell />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {assignUsers.map((u) => {
                  const holds = knownHolders.has(u.id);
                  // Rule (docs/06): assigning requires the user to hold
                  // the role's single namespace — same gate as the Users
                  // drawer; the backend skips with this exact reason, so
                  // the button is disabled here instead.
                  const missing = (u.namespaces ?? []).includes(assigning.namespace) ? [] : [assigning.namespace];
                  const ineligible = u.status !== 'active' || missing.length > 0;
                  return (
                    <TableRow key={u.id} hover>
                      <TableCell><span className="font-mono">{u.username}</span></TableCell>
                      <TableCell><span className="hint">{u.source}</span></TableCell>
                      <TableCell><span className="hint">{u.status}</span></TableCell>
                      <TableCell>
                        <span className="hint">
                          {u.namespaces && u.namespaces.length > 0 ? u.namespaces.join(' · ') : 'none'}
                        </span>
                        {missing.length > 0 && (
                          <Chip size="small" color="warning" className="ml-1" title={`needs: ${missing.join(', ')} — assign the namespace first`} label={`needs ${missing.join(', ')}`} />
                        )}
                      </TableCell>
                      <TableCell>
                        {holds ? (
                          <Button variant="text" color="error" size="small" disabled={busy} onClick={() => void unassignOne(assigning, u.id)}>remove</Button>
                        ) : (
                          <Button
                            variant="text"
                            size="small"
                            className={ineligible ? 'opacity-50' : ''}
                            disabled={busy || ineligible}
                            title={
                              missing.length > 0
                                ? `needs: ${missing.join(', ')} — assign the namespace first`
                                : u.status !== 'active'
                                  ? 'user is not active'
                                  : 'assign this role'
                            }
                            onClick={() => void assignSelected(assigning, [u.id])}
                          >
                            assign
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            </TableContainer>
            {assignLoading && (
              <div className="absolute inset-0 flex items-center justify-center bg-base-100/60">
                <CircularProgress size={20} aria-label="loading" />
              </div>
            )}
            {!assignLoading && assignUsers.length === 0 && (
              <p className="hint p-4 text-center">
                {assignSearch.trim() ? `no users match “${assignSearch.trim()}”` : 'no users found'}
              </p>
            )}
          </Paper>

          <p className="hint">
            the role's keys union with the user's other sources at mint time — no per-user grant rows are
            written. Assigning requires the user to hold the role's namespace ({assigning.namespace});
            a user may hold zero or many roles
          </p>
        </Modal>
      )}

      {deleting && (
        <Modal
          title={`Delete ${deleting.name}?`}
          size="sm"
          onClose={() => setDeleting(null)}
          footer={
            <>
              <Button variant="contained" color="error" size="small" disabled={busy} onClick={() => void remove(deleting)}>
                Delete role
              </Button>
              <Button variant="text" size="small" onClick={() => setDeleting(null)}>cancel</Button>
            </>
          }
        >
          <Alert severity="error" icon={<TriangleAlert className="shrink-0" aria-hidden />}>
            {deleting.userCount > 0
              ? `${deleting.userCount} user${deleting.userCount === 1 ? '' : 's'} hold${deleting.userCount === 1 ? 's' : ''} this role and lose its claims on their next token. Direct grants are untouched.`
              : 'nobody holds this role — nothing else changes.'}
          </Alert>
        </Modal>
      )}
    </section>
  );
}
