import { useCallback, useEffect, useState } from 'react';
import { api, type ScopeView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';

/**
 * Scopes: named bundles of service namespaces that gate client tokens
 * (docs/06). A client bound to a scope only ever receives claims from the
 * scope's services — e.g. an 'hr' scope bound to the hr client keeps
 * sales.* grants out of its tokens even when the user has them.
 */
export function ScopesPage() {
  const [scopes, setScopes] = useState<ScopeView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', services: '' });
  const [formError, setFormError] = useState<string | null>(null);

  const [editing, setEditing] = useState<ScopeView | null>(null);
  const [editForm, setEditForm] = useState({ name: '', description: '', services: '' });

  const load = useCallback(async () => {
    try {
      setScopes(await api.scopes());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function parseServices(raw: string): string[] | null {
    const parts = raw.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    const bad = parts.find((s) => !/^[a-z0-9-]{2,50}$/.test(s) || s.includes('.'));
    return bad ? null : [...new Set(parts)];
  }

  async function createScope() {
    setFormError(null);
    const name = form.name.trim();
    if (!/^[a-z0-9-]{2,50}$/.test(name)) { setFormError('scope name: 2-50 chars, lowercase letters/digits/dashes'); return; }
    const services = parseServices(form.services);
    if (!services) { setFormError('services: one or more bare namespaces, comma/space separated (e.g. hr, sales)'); return; }

    setBusy(true);
    try {
      await api.createScope({ name, description: form.description.trim() || undefined, services });
      toast(`scope '${name}' created`, 'ok');
      setForm({ name: '', description: '', services: '' });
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
    const services = parseServices(editForm.services);
    if (!services) { toast('services: one or more bare namespaces (e.g. hr, sales)', 'error'); return; }
    setBusy(true);
    try {
      await api.updateScope(editing.id, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || null,
        services,
      });
      toast(`scope '${editing.name}' updated — new tokens follow immediately`, 'ok');
      setEditing(null);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(s: ScopeView) {
    const bound = s.clientIds.length > 0 ? ` It is bound to ${s.clientIds.length} client(s) — unbind them first.` : '';
    if (!window.confirm(`Delete scope '${s.name}'?${bound}`)) return;
    setBusy(true);
    try {
      await api.deleteScope(s.id);
      toast(`scope '${s.name}' deleted`, 'ok');
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">
        Scopes <span className="meta font-normal">{scopes.length} defined</span>
      </h2>

      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}

      <div>
        <button className="btn btn-secondary btn-sm" onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
          + Create scope
        </button>
      </div>

      {showCreate && (
        <form className="card bg-base-100 shadow-sm" onSubmit={(e) => { e.preventDefault(); void createScope(); }} aria-label="create scope">
          <div className="card-body p-4 gap-3">
            <h3 className="font-semibold">Create a scope</h3>
            <p className="hint">a named bundle of service namespaces — a client bound to it only receives claims from these services</p>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="form-control w-full">
                <div className="label pb-1"><span className="label-text">Name *</span></div>
                <input className="input input-bordered input-sm w-full" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="hr" autoComplete="off" />
              </label>
              <label className="form-control w-full">
                <div className="label pb-1"><span className="label-text">Service namespaces * (comma/space separated)</span></div>
                <input className="input input-bordered input-sm w-full" value={form.services} onChange={(e) => setForm({ ...form, services: e.target.value })} placeholder="hr, sales" autoComplete="off" />
              </label>
            </div>
            <label className="form-control w-full">
              <div className="label pb-1"><span className="label-text">Description</span></div>
              <input className="input input-bordered input-sm w-full" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="HR portal claims (hr.* only)" autoComplete="off" />
            </label>
            {formError && <p className="error" role="alert">{formError}</p>}
            <div>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !form.name.trim() || !form.services.trim()}>
                Create scope
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>Scope</th>
              <th>Services</th>
              <th>Bound clients</th>
              <th>Description</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {scopes.map((s) => (
              <tr key={s.id} className="hover">
                <td><code className="kbd kbd-sm">{s.name}</code></td>
                <td className="flex flex-wrap gap-1">
                  {s.services.map((svc) => <span key={svc} className="badge badge-primary badge-sm">{svc}</span>)}
                </td>
                <td>
                  {s.clientIds.length > 0
                    ? <span className="hint">{s.clientIds.join(', ')}</span>
                    : <span className="hint opacity-50">none</span>}
                </td>
                <td><span className="hint">{s.description ?? '—'}</span></td>
                <td>
                  <div className="flex gap-1">
                    <button className="btn btn-ghost btn-xs" onClick={() => { setEditing(s); setEditForm({ name: s.name, description: s.description ?? '', services: s.services.join(', ') }); }}>edit</button>
                    <button className="btn btn-ghost btn-xs text-error" disabled={busy} onClick={() => void remove(s)}>delete</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {scopes.length === 0 && <p className="meta">no scopes — create one, then bind clients to it on the Clients page</p>}

      {editing && (
        <div className="card bg-base-100 shadow-sm">
          <div className="card-body p-4 gap-3">
            <h3 className="font-semibold flex items-center gap-2">
              <code className="kbd kbd-sm">{editing.name}</code>
              <button className="btn btn-ghost btn-xs" onClick={() => setEditing(null)}>close</button>
            </h3>
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="form-control w-full">
                <div className="label pb-1"><span className="label-text">Name</span></div>
                <input className="input input-bordered input-sm w-full" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
              </label>
              <label className="form-control w-full">
                <div className="label pb-1"><span className="label-text">Service namespaces</span></div>
                <input className="input input-bordered input-sm w-full" value={editForm.services} onChange={(e) => setEditForm({ ...editForm, services: e.target.value })} />
              </label>
            </div>
            <label className="form-control w-full">
              <div className="label pb-1"><span className="label-text">Description</span></div>
              <input className="input input-bordered input-sm w-full" value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
            </label>
            <p className="hint">edits apply to the next token — already-issued tokens die with their exp/sid</p>
            <div className="flex gap-2">
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void saveEdit()}>Save</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>cancel</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
