import { useCallback, useEffect, useState } from 'react';
import { api, type BundleView, type AdminUser } from '../api/client.js';
import { useToast } from '../components/Toasts.js';
import { ClaimTreePicker } from '../components/ClaimTreePicker.js';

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

  // assign drawer: the bundle being assigned + its current holders + search
  const [assigning, setAssigning] = useState<BundleView | null>(null);
  const [assignUsers, setAssignUsers] = useState<AdminUser[]>([]);
  const [assignSearch, setAssignSearch] = useState('');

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

  async function createBundle() {
    setFormError(null);
    const name = form.name.trim();
    if (!/^[a-z0-9][a-z0-9_-]{1,49}$/.test(name)) {
      setFormError('bundle name: 2-50 chars, start with a letter/digit, then letters/digits/_/- (lowercase)');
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
    const claimsErr = validClaims(editForm.claims);
    if (claimsErr) { toast(claimsErr, 'error'); return; }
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
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(b: BundleView) {
    const holdersNote = b.userCount > 0 ? ` ${b.userCount} user(s) hold it and lose its claims.` : '';
    if (!window.confirm(`Delete bundle '${b.name}'?${holdersNote}`)) return;
    setBusy(true);
    try {
      await api.deleteBundle(b.id);
      toast(`bundle '${b.name}' deleted`, 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  // -- assignment drawer ----------------------------------------------

  /** user ids already holding this bundle, filled lazily per visible user
   *  via the assign result's 'already assigned' skip — the API has no
   *  bulk-holders endpoint by design (the bundle view carries only a count). */
  const [knownHolders, setKnownHolders] = useState<Set<string>>(new Set());

  async function openAssign(b: BundleView) {
    setAssigning(b);
    setAssignSearch('');
    setKnownHolders(new Set());
    try {
      const users = await api.users({ pageSize: 100 });
      setAssignUsers(users.items);
    } catch (err) {
      toast((err as Error).message, 'error');
      setAssigning(null);
    }
  }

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
      toast(`assignment removed — direct grants untouched`, 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  const visibleUsers = assignUsers.filter((u) =>
    u.username.toLowerCase().includes(assignSearch.toLowerCase()));

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">
        Claim bundles <span className="meta font-normal">{bundles.length} defined</span>
      </h2>

      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}

      <div>
        <button className="btn btn-secondary btn-sm" onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
          + Create bundle
        </button>
      </div>

      {showCreate && (
        <form className="form-card" onSubmit={(e) => { e.preventDefault(); void createBundle(); }} aria-label="create bundle">
          <div className="card-body">
            <div>
              <h3 className="font-semibold">Create a bundle</h3>
              <p className="hint">a named collection of claim keys — assign it to many users instead of granting each claim per user. The keys union with direct grants at mint time; editing the bundle re-propagates to every holder on their next token.</p>
            </div>

            <div className="form-grid">
              <label className="field">
                <span className="label-text">Name *</span>
                <input className="field-input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="hr-editor" autoComplete="off" />
                <span className="field-help">lowercase letters/digits/_/- — shown on the Users page</span>
              </label>
              <label className="field">
                <span className="label-text">Description</span>
                <input className="field-input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="HR editor role" autoComplete="off" />
              </label>
            </div>

            <ClaimTreePicker
              label="Claim keys *"
              help="picked from the catalog tree — service/controller rows are wildcards, action rows are exact keys"
              selected={form.claims}
              onChange={(claims) => setForm({ ...form, claims })}
            />

            {formError && <p className="error" role="alert">{formError}</p>}

            <div className="form-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !form.name.trim() || form.claims.length === 0}>
                Create bundle
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setShowCreate(false); setFormError(null); }}>
                cancel
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>Bundle</th>
              <th>Claims</th>
              <th>Holders</th>
              <th>Description</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {bundles.map((b) => (
              <tr key={b.id} className="hover">
                <td><code className="kbd kbd-sm">{b.name}</code></td>
                <td className="flex flex-wrap gap-1 max-w-md">
                  {b.claims.map((k) => <span key={k} className="badge badge-primary badge-sm font-mono">{k}</span>)}
                </td>
                <td>
                  {b.userCount > 0
                    ? <span className="hint">{b.userCount} user(s)</span>
                    : <span className="hint opacity-50">none</span>}
                </td>
                <td><span className="hint">{b.description ?? '—'}</span></td>
                <td>
                  <div className="flex gap-1">
                        <button className="btn btn-ghost btn-xs" onClick={() => { setEditing(b); setEditForm({ name: b.name, description: b.description ?? '', claims: b.claims }); }}>edit</button>
                    <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => void openAssign(b)}>assign</button>
                    <button className="btn btn-ghost btn-xs text-error" disabled={busy} onClick={() => void remove(b)}>delete</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {bundles.length === 0 && <p className="meta">no bundles — create one, then assign it to users from this page or the Users page</p>}

      {editing && (
        <div className="form-card">
          <div className="card-body">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold flex items-center gap-2">
                Edit <code className="kbd kbd-sm">{editing.name}</code>
              </h3>
              <button className="btn btn-ghost btn-xs" onClick={() => setEditing(null)}>close</button>
            </div>

            <div className="form-grid">
              <label className="field">
                <span className="label-text">Name</span>
                <input className="field-input" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
              </label>
              <label className="field">
                <span className="label-text">Description</span>
                <input className="field-input" value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
              </label>
            </div>

            <ClaimTreePicker
              label="Claim keys"
              help="edits apply to every holder's next token — already-issued tokens die with their exp/sid"
              selected={editForm.claims}
              onChange={(claims) => setEditForm({ ...editForm, claims })}
            />

            <div className="form-actions">
              <button className="btn btn-primary btn-sm" disabled={busy || editForm.claims.length === 0} onClick={() => void saveEdit()}>Save</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>cancel</button>
            </div>
          </div>
        </div>
      )}

      {assigning && (
        <div className="form-card">
          <div className="card-body">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold flex items-center gap-2">
                Assign <code className="kbd kbd-sm">{assigning.name}</code>
                <span className="meta">{assigning.claims.length} claims</span>
              </h3>
              <button className="btn btn-ghost btn-xs" onClick={() => setAssigning(null)}>close</button>
            </div>

            <input
              className="field-input"
              placeholder="search users by username…"
              value={assignSearch}
              onChange={(e) => setAssignSearch(e.target.value)}
            />

            <div className="overflow-x-auto rounded-box border border-base-300">
              <table className="table table-sm">
                <thead>
                  <tr>
                    <th>User</th>
                    <th>Source</th>
                    <th>Status</th>
                    <th>Namespaces</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleUsers.map((u) => {
                    const holds = knownHolders.has(u.id);
                    // Rule (docs/06): assigning requires the user to hold
                    // EVERY namespace the bundle draws from — same gate as
                    // the Users drawer; the backend skips with this exact
                    // reason, so the button is disabled here instead.
                    const needed = [...new Set(assigning.claims.map((k) => k.split('.')[0]!))];
                    const missing = needed.filter((ns) => !(u.namespaces ?? []).includes(ns));
                    const ineligible = u.status !== 'active' || missing.length > 0;
                    return (
                      <tr key={u.id} className="hover">
                        <td><span className="font-mono">{u.username}</span></td>
                        <td><span className="hint">{u.source}</span></td>
                        <td><span className="hint">{u.status}</span></td>
                        <td>
                          <span className="hint">
                            {u.namespaces && u.namespaces.length > 0 ? u.namespaces.join(' · ') : 'none'}
                          </span>
                        </td>
                        <td>
                          {holds ? (
                            <button className="btn btn-ghost btn-xs text-error" disabled={busy} onClick={() => void unassignOne(assigning, u.id)}>remove</button>
                          ) : (
                            <button
                              className={`btn btn-ghost btn-xs ${ineligible ? 'opacity-50' : ''}`}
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
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="hint">
              the bundle's keys union with the user's direct grants at mint time — no per-user grant rows are
              written. Assigning requires the user to hold every namespace the bundle draws from
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
