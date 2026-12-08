import { useCallback, useEffect, useState } from 'react';
import { api, type ClientSecretView, type OidcClientView, type ScopeView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';

/**
 * Clients: register relying services and manage their credentials —
 * the "which services may authenticate" surface (docs/06). Secrets are
 * generated server-side and shown EXACTLY ONCE (create / rotate), the
 * same UX as GitHub PATs; the list never contains them.
 */
export function ClientsPage() {
  const [clients, setClients] = useState<OidcClientView[]>([]);
  const [scopes, setScopes] = useState<ScopeView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  // one-time secret reveal (create or rotate) — dismissed by the admin
  const [secret, setSecret] = useState<ClientSecretView | null>(null);

  // create form
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ clientId: '', clientName: '', serviceNamespace: '', redirectUris: '', scopeId: '' });
  const [formError, setFormError] = useState<string | null>(null);

  // edit drawer
  const [editing, setEditing] = useState<OidcClientView | null>(null);
  const [editForm, setEditForm] = useState({ clientName: '', redirectUris: '', scopeId: '' });

  const load = useCallback(async () => {
    try {
      const [cs, scs] = await Promise.all([api.clients(), api.scopes()]);
      setClients(cs);
      setScopes(scs);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function parseUris(raw: string): string[] | null {
    const uris = raw.split('\n').map((u) => u.trim()).filter(Boolean);
    if (uris.length === 0) return null;
    const bad = uris.find((u) => !/^https?:\/\//.test(u));
    return bad ? null : uris;
  }

  async function createClient() {
    setFormError(null);
    const clientId = form.clientId.trim();
    if (clientId.length < 3) { setFormError('client id must be 3+ characters'); return; }
    if (!form.clientName.trim()) { setFormError('client name is required'); return; }
    if (!form.serviceNamespace.trim()) { setFormError('service namespace is required (e.g. inventory)'); return; }
    const uris = parseUris(form.redirectUris);
    if (!uris) { setFormError('redirect URIs: one absolute http(s) URL per line'); return; }

    setBusy(true);
    try {
      const created = await api.createClient({
        clientId,
        clientName: form.clientName.trim(),
        serviceNamespace: form.serviceNamespace.trim(),
        redirectUris: uris,
        ...(form.scopeId ? { scopeId: form.scopeId } : {}),
      });
      setSecret(created); // one-time reveal
      toast(`client '${created.clientId}' registered — copy the secret now, it won't be shown again`, 'ok');
      setForm({ clientId: '', clientName: '', serviceNamespace: '', redirectUris: '', scopeId: '' });
      setShowCreate(false);
      await load();
    } catch (err) {
      setFormError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function rotate(id: string, clientId: string) {
    if (!window.confirm(`Rotate the secret for '${clientId}'? The old secret stops working immediately.`)) return;
    setBusy(true);
    try {
      const rotated = await api.rotateClientSecret(id);
      setSecret(rotated);
      toast(`secret rotated for '${clientId}' — copy the new secret now`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function openEdit(c: OidcClientView) {
    setEditing(c);
    setEditForm({ clientName: c.clientName, redirectUris: c.redirectUris.join('\n'), scopeId: c.scopeId ?? '' });
  }

  async function saveEdit() {
    if (!editing) return;
    const uris = parseUris(editForm.redirectUris);
    if (!uris) { toast('redirect URIs: one absolute http(s) URL per line', 'error'); return; }
    setBusy(true);
    try {
      await api.updateClient(editing.id, {
        clientName: editForm.clientName.trim(),
        redirectUris: uris,
        // '' = unassigned (own-namespace claims only, the default)
        scopeId: editForm.scopeId || null,
      });
      toast(`client '${editing.clientId}' updated`, 'ok');
      setEditing(null);
      await load();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function copySecret(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast('secret copied to clipboard', 'ok');
    } catch {
      toast('clipboard blocked — select the text manually', 'error');
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">
        Clients <span className="meta font-normal">{clients.length} registered</span>
      </h2>

      {secret && (
        <div className="alert alert-warning shadow-sm" role="alertdialog" aria-label="client secret">
          <div className="flex flex-col gap-2 w-full">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="font-semibold">
                Secret for <code className="kbd kbd-sm">{secret.clientId}</code>
              </h3>
              <button className="btn btn-ghost btn-xs" onClick={() => setSecret(null)}>dismiss</button>
            </div>
            <p className="hint">shown once — copy it now; the IdP will never return it again</p>
            <div className="flex items-center gap-2 flex-wrap">
              <code className="secret">{secret.clientSecret}</code>
              <button className="btn btn-sm" onClick={() => void copySecret(secret.clientSecret)}>Copy</button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}

      <div>
        <button className="btn btn-secondary btn-sm" onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
          + Register client
        </button>
      </div>

      {showCreate && (
        <form className="card bg-base-100 shadow-sm" onSubmit={(e) => { e.preventDefault(); void createClient(); }} aria-label="register client">
          <div className="card-body p-4 gap-3">
            <h3 className="font-semibold">Register a client</h3>
            <p className="hint">a confidential OIDC client (client_secret_basic) — the service exchanges code for token with id + secret</p>
            <div className="grid sm:grid-cols-3 gap-3">
              <label className="form-control w-full">
                <div className="label pb-1"><span className="label-text">Client id *</span></div>
                <input className="input input-bordered input-sm w-full" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} placeholder="billing-portal" autoComplete="off" />
              </label>
              <label className="form-control w-full">
                <div className="label pb-1"><span className="label-text">Display name *</span></div>
                <input className="input input-bordered input-sm w-full" value={form.clientName} onChange={(e) => setForm({ ...form, clientName: e.target.value })} placeholder="Billing Portal" autoComplete="off" />
              </label>
              <label className="form-control w-full">
                <div className="label pb-1"><span className="label-text">Service namespace *</span></div>
                <input className="input input-bordered input-sm w-full" value={form.serviceNamespace} onChange={(e) => setForm({ ...form, serviceNamespace: e.target.value })} placeholder="billing" autoComplete="off" />
              </label>
            </div>
            <label className="form-control w-full">
              <div className="label pb-1"><span className="label-text">Redirect URIs * (one per line)</span></div>
              <textarea
                className="textarea textarea-bordered w-full font-mono"
                value={form.redirectUris}
                onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
                placeholder={'http://localhost:5000/callback'}
                rows={2}
                autoComplete="off"
              />
            </label>
            <label className="form-control w-full">
              <div className="label pb-1">
                <span className="label-text">Claim scope</span>
                <span className="label-text-alt hint">optional widening — the client may request this scope to also carry its services' claims</span>
              </div>
              <select
                className="select select-bordered select-sm w-full"
                value={form.scopeId}
                onChange={(e) => setForm({ ...form, scopeId: e.target.value })}
              >
                <option value="">no scope — own namespace only (default)</option>
                {scopes.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.services.join(', ')})</option>
                ))}
              </select>
            </label>
            {formError && <p className="error" role="alert">{formError}</p>}
            <div>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={busy || !form.clientId.trim() || !form.clientName.trim() || !form.serviceNamespace.trim() || !form.redirectUris.trim()}
              >
                Register client
              </button>
            </div>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>Client id</th>
              <th>Name</th>
              <th>Namespace</th>
              <th>Scope</th>
              <th>Redirect URIs</th>
              <th>Created</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {clients.map((c) => (
              <tr key={c.id} className="hover">
                <td><code className="kbd kbd-sm">{c.clientId}</code></td>
                <td>{c.clientName}</td>
                <td><code className="kbd kbd-sm">{c.serviceNamespace}</code></td>
                <td>
                  {c.scopeName
                    ? <span className="badge badge-success badge-sm" title={scopes.find((s) => s.id === c.scopeId)?.services.join(', ')}>{c.scopeName}</span>
                    : <span className="badge badge-ghost badge-sm" title="no widening — own namespace claims only">none</span>}
                </td>
                <td className="max-w-64"><span className="hint break-all">{c.redirectUris.join(', ')}</span></td>
                <td><span className="hint">{new Date(c.createdAt).toLocaleDateString()}</span></td>
                <td>
                  <div className="flex gap-1">
                    <button className="btn btn-ghost btn-xs" onClick={() => openEdit(c)}>edit</button>
                    <button className="btn btn-ghost btn-xs text-error" disabled={busy} onClick={() => void rotate(c.id, c.clientId)}>rotate secret</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {clients.length === 0 && <p className="meta">no clients registered — register one to let a service authenticate</p>}

      {editing && (
        <div className="card bg-base-100 shadow-sm">
          <div className="card-body p-4 gap-3">
            <h3 className="font-semibold flex items-center gap-2">
              <code className="kbd kbd-sm">{editing.clientId}</code>
              <button className="btn btn-ghost btn-xs" onClick={() => setEditing(null)}>close</button>
            </h3>
            <label className="form-control w-full">
              <div className="label pb-1"><span className="label-text">Display name</span></div>
              <input className="input input-bordered input-sm w-full" value={editForm.clientName} onChange={(e) => setEditForm({ ...editForm, clientName: e.target.value })} />
            </label>
            <label className="form-control w-full">
              <div className="label pb-1"><span className="label-text">Redirect URIs (one per line)</span></div>
              <textarea className="textarea textarea-bordered w-full font-mono" value={editForm.redirectUris} onChange={(e) => setEditForm({ ...editForm, redirectUris: e.target.value })} rows={3} />
            </label>
            <label className="form-control w-full">
              <div className="label pb-1">
                <span className="label-text">Claim scope</span>
                <span className="label-text-alt hint">optional widening — the client must request this scope by name to use it</span>
              </div>
              <select
                className="select select-bordered select-sm w-full"
                value={editForm.scopeId}
                onChange={(e) => setEditForm({ ...editForm, scopeId: e.target.value })}
              >
                <option value="">no scope — own namespace only (default)</option>
                {scopes.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.services.join(', ')})</option>
                ))}
              </select>
            </label>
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
