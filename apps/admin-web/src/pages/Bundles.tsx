import { useCallback, useEffect, useState } from 'react';
import { Search, TriangleAlert } from 'lucide-react';
import { api, type BundleView, type AdminUser } from '../api/client.js';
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
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
} from '@mui/material';

/**
 * Claim bundles (docs/04): named, reusable collections of claim keys.
 * Define a curated set once ('hr-editor' → hr.employees.list + update),
 * then assign it to many users — instead of granting each claim per user.
 * The bundle's keys union with direct grants at mint time, so editing a
 * bundle re-propagates to every holder on their next token.
 *
 * Claim keys are chosen in the catalog tree (ClaimTreePicker), not typed:
 * service and controller rows are wildcard grants, action rows are full
 * leaf keys — the same keys the IdP's grant gate accepts, so the old
 * free-text grammar errors cannot happen here at all.
 *
 * Create, edit, assign and delete are all modals (the docs/15 pattern) —
 * nothing stacks under the table or pushes it off-screen.
 */
export function BundlesPage() {
  const [bundles, setBundles] = useState<BundleView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', claims: [] as string[] });
  const [formError, setFormError] = useState<string | null>(null);

  const [editing, setEditing] = useState<BundleView | null>(null);
  const [editForm, setEditForm] = useState({ name: '', description: '', claims: [] as string[] });
  const [editError, setEditError] = useState<string | null>(null);

  // assign modal: the bundle being assigned + the loaded user page + search
  const [assigning, setAssigning] = useState<BundleView | null>(null);
  const [assignUsers, setAssignUsers] = useState<AdminUser[]>([]);
  const [assignLoading, setAssignLoading] = useState(false);
  const [assignSearch, setAssignSearch] = useState('');

  // delete confirm modal
  const [deleting, setDeleting] = useState<BundleView | null>(null);

  /**
   * The API exposes no per-bundle holders list (the bundle view carries
   * only a count), so the drawer probes each loaded user's bundles. Only
   * unprobed users are fetched — a search reload must not re-add a user
   * that was just unassigned in this same drawer.
   */
  const [knownHolders, setKnownHolders] = useState<Set<string>>(new Set());
  const [probed, setProbed] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      setBundles(await api.bundles());
    } catch (err) {
      setError((err as Error).message);
    }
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
  function validClaims(claims: string[]): string | null {
    if (claims.length === 0) return 'pick at least one claim in the catalog tree';
    return null;
  }

  const NAME_RE = /^[a-z0-9][a-z0-9_-]{1,49}$/;
  const NAME_HELP = 'bundle name: 2-50 chars, start with a letter/digit, then letters/digits/_/- (lowercase)';

  async function createBundle() {
    setFormError(null);
    const name = form.name.trim();
    if (!NAME_RE.test(name)) {
      setFormError(NAME_HELP);
      return;
    }
    const claimsErr = validClaims(form.claims);
    if (claimsErr) { setFormError(claimsErr); return; }

    setBusy(true);
    try {
      await api.createBundle({ name, claimKeys: form.claims, description: form.description.trim() || undefined });
      toast(`bundle '${name}' created`, 'ok');
      setForm({ name: '', description: '', claims: [] });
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
    const claimsErr = validClaims(editForm.claims);
    if (claimsErr) { setEditError(claimsErr); return; }
    setBusy(true);
    try {
      await api.updateBundle(editing.id, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || null,
        claimKeys: editForm.claims,
      });
      toast(`bundle '${editing.name}' updated — holders' next tokens follow immediately`, 'ok');
      setEditing(null);
      await load();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(b: BundleView) {
    setBusy(true);
    try {
      await api.deleteBundle(b.id);
      toast(`bundle '${b.name}' deleted`, 'ok');
      setDeleting(null);
      // the assign modal dies with its bundle
      if (assigning?.id === b.id) setAssigning(null);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  // -- assign modal ---------------------------------------------------

  /** seed holder state for users we haven't probed in this drawer session */
  async function probeHolders(b: BundleView, users: AdminUser[]) {
    const fresh = users.filter((u) => !probed.has(u.id));
    if (fresh.length === 0) return;
    setProbed((prev) => {
      const next = new Set(prev);
      for (const u of fresh) next.add(u.id);
      return next;
    });
    const results = await Promise.allSettled(fresh.map((u) => api.userBundles(u.id)));
    const holders = new Set<string>();
    results.forEach((r, i) => {
      if (r.status === 'fulfilled' && Array.isArray(r.value) && r.value.some((row) => row.id === b.id)) {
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
  function openAssign(b: BundleView) {
    setAssigning(b);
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

  async function assignSelected(b: BundleView, userIds: string[]) {
    if (userIds.length === 0) { toast('select at least one user', 'error'); return; }
    setBusy(true);
    try {
      const res = await api.assignBundle(b.id, userIds);
      // the ids that got the bundle (plus 'already assigned' skips) tell us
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

  async function unassignOne(b: BundleView, userId: string) {
    setBusy(true);
    try {
      await api.unassignBundle(b.id, userId);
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

  const bundleColumns: Column<BundleView>[] = [
    {
      header: 'Bundle',
      cell: (b) => (
        <div className="min-w-0">
          <code className="kbd kbd-sm">{b.name}</code>
          {b.description && <p className="hint mt-0.5 max-w-xs truncate">{b.description}</p>}
        </div>
      ),
    },
    {
      header: 'Claims',
      cell: (b) => (
        <span className="flex max-w-md flex-wrap gap-1">
          {b.claims.map((k) => <Chip key={k} size="small" color="primary" variant="outlined" className="font-mono" label={k} />)}
        </span>
      ),
    },
    {
      header: 'Holders',
      cell: (b) =>
        b.userCount > 0
          ? <span className="hint">{b.userCount} user(s)</span>
          : <span className="hint opacity-50">none</span>,
    },
    { header: 'Updated', cell: (b) => <span className="hint">{new Date(b.updatedAt).toLocaleDateString()}</span> },
    {
      header: null,
      cell: (b) => (
        <div className="flex justify-end gap-1">
          <Button variant="text" size="small" onClick={() => { setEditing(b); setEditForm({ name: b.name, description: b.description ?? '', claims: b.claims }); setEditError(null); }}>edit</Button>
          <Button variant="text" size="small" disabled={busy} onClick={() => openAssign(b)}>assign</Button>
          <Button variant="text" color="error" size="small" disabled={busy} onClick={() => setDeleting(b)}>delete</Button>
        </div>
      ),
      className: 'text-right',
    },
  ];

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Claim bundles"
        desc="Named, reusable collections of claim keys — assign once to many users instead of granting each claim per user."
        actions={<span className="meta">{bundles.length} defined</span>}
      />

      {error && (
        <p className="error" role="alert">
          {error}{' '}
          <IconButton aria-label="dismiss error" size="small" onClick={() => setError(null)}>
            <span aria-hidden>×</span>
          </IconButton>
        </p>
      )}

      <div>
        <Button variant="contained" color="secondary" size="small" onClick={() => { setForm({ name: '', description: '', claims: [] }); setShowCreate(true); setFormError(null); }}>
          + Create bundle
        </Button>
      </div>

      {showCreate && (
        <Modal
          title="Create a bundle"
          description="a named collection of claim keys — assign it to many users instead of granting each claim per user"
          size="lg"
          onClose={() => { setShowCreate(false); setFormError(null); }}
          footer={
            <>
              <Button variant="contained" size="small" disabled={busy || !form.name.trim() || form.claims.length === 0} onClick={() => void createBundle()}>
                Create bundle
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

          <ClaimTreePicker
            label="Claim keys *"
            help="picked from the catalog tree — service/controller rows are wildcards, action rows are exact keys"
            selected={form.claims}
            onChange={(claims) => setForm({ ...form, claims })}
          />

          {formError && <Alert severity="error" role="alert">{formError}</Alert>}

          <p className="hint">the keys union with direct grants at mint time; editing the bundle re-propagates to every holder on their next token</p>
        </Modal>
      )}

      <DataTable
        columns={bundleColumns}
        rows={bundles}
        rowKey={(b) => b.id}
        emptyTitle="no bundles — create one, then assign it to users from this page or the Users page"
        aria-label="claim bundles"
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

          <ClaimTreePicker
            label="Claim keys"
            help="edits apply to every holder's next token — already-issued tokens die with their exp/sid"
            selected={editForm.claims}
            onChange={(claims) => setEditForm({ ...editForm, claims })}
          />

          {editError && <Alert severity="error" role="alert">{editError}</Alert>}
        </Modal>
      )}

      {assigning && (
        <Modal
          title={`Assign ${assigning.name}`}
          description={`${assigning.claims.length} claim${assigning.claims.length === 1 ? '' : 's'} — the keys union with each user's direct grants at mint time`}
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
                  // EVERY namespace the bundle draws from — same gate as
                  // the Users drawer; the backend skips with this exact
                  // reason, so the button is disabled here instead.
                  const needed = [...new Set(assigning.claims.map((k) => k.split('.')[0]!))];
                  const missing = needed.filter((ns) => !(u.namespaces ?? []).includes(ns));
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
                          <Chip size="small" color="warning" className="ml-1" title={`needs: ${missing.join(', ')} — assign the namespace(s) first`} label={`needs ${missing.join(', ')}`} />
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
                                ? `needs: ${missing.join(', ')} — assign the namespace(s) first`
                                : u.status !== 'active'
                                  ? 'user is not active'
                                  : 'assign this bundle'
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
            the bundle's keys union with the user's direct grants at mint time — no per-user grant rows are
            written. Assigning requires the user to hold every namespace the bundle draws from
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
                Delete bundle
              </Button>
              <Button variant="text" size="small" onClick={() => setDeleting(null)}>cancel</Button>
            </>
          }
        >
          <Alert severity="error" icon={<TriangleAlert className="shrink-0" aria-hidden />}>
            {deleting.userCount > 0
              ? `${deleting.userCount} user${deleting.userCount === 1 ? '' : 's'} hold${deleting.userCount === 1 ? 's' : ''} this bundle and lose its claims on their next token. Direct grants are untouched.`
              : 'nobody holds this bundle — nothing else changes.'}
          </Alert>
        </Modal>
      )}
    </section>
  );
}
