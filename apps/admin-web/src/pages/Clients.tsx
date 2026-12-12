import { useCallback, useEffect, useState } from 'react';
import { api, type ClientSecretView, type OidcClientView, type ScopeView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';

/**
 * Clients: register relying services and manage their credentials —
 * the "which services may authenticate" surface (docs/06). Secrets are
 * generated server-side and shown EXACTLY ONCE (create / rotate), the
 * same UX as GitHub PATs; the list never contains them.
 *
 * Scope assignment is M:N (checkbox card list): each assigned scope is a
 * widening the client exercises by requesting that scope's name — zero
 * assignments = own-namespace claims only (the default).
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
  const [form, setForm] = useState({ clientId: '', clientName: '', serviceNamespace: '', redirectUris: '', scopeIds: [] as string[] });
  const [formError, setFormError] = useState<string | null>(null);

  // edit drawer
  const [editing, setEditing] = useState<OidcClientView | null>(null);
  const [editForm, setEditForm] = useState({ clientName: '', redirectUris: '', scopeIds: [] as string[], trusted: false });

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
        ...(form.scopeIds.length > 0 ? { scopeIds: form.scopeIds } : {}),
      });
      setSecret(created); // one-time reveal
      toast(`client '${created.clientId}' registered — copy the secret now, it won't be shown again`, 'ok');
      setForm({ clientId: '', clientName: '', serviceNamespace: '', redirectUris: '', scopeIds: [] });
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
    setEditForm({ clientName: c.clientName, redirectUris: c.redirectUris.join('\n'), scopeIds: [...c.scopeIds], trusted: c.trusted });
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
        scopeIds: editForm.scopeIds, // [] clears all — own namespace only
        trusted: editForm.trusted, // flips the /svc claims-write gate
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

  /** Checkbox card list of assignable scopes (M:N). Used by both the create
   *  form and the edit drawer — each card shows the scope's services so the
   *  admin sees WHAT widens, not just a name. */
  function scopeChecklist(selected: string[], onToggle: (scopeId: string) => void, testId: string) {
    if (scopes.length === 0) {
      return <p className="hint">no scopes defined yet — the client gets its own namespace's claims only (create scopes on the Scopes page)</p>;
    }
    return (
      <div className="grid gap-2 sm:grid-cols-2" data-testid={testId} role="group" aria-label="Assigned claim scopes">
        {scopes.map((s) => {
          const on = selected.includes(s.id);
          return (
            <label key={s.id} className={`check-row ${on ? 'selected' : ''}`}>
              <input
                type="checkbox"
                className="checkbox checkbox-sm checkbox-primary"
                checked={on}
                onChange={() => onToggle(s.id)}
                aria-label={`assign scope ${s.name}`}
              />
              <span className="flex min-w-0 flex-col">
                <span className="flex items-center gap-2">
                  <code className="text-sm font-semibold">{s.name}</code>
                  {s.clientIds.length > 0 && <span className="hint">{s.clientIds.length} client(s)</span>}
                </span>
                <span className="hint truncate" title={s.services.join(', ')}>{s.services.join(', ')}</span>
              </span>
            </label>
          );
        })}
      </div>
    );
  }

  const toggleFormScope = (scopeId: string) =>
    setForm((f) => ({ ...f, scopeIds: f.scopeIds.includes(scopeId) ? f.scopeIds.filter((x) => x !== scopeId) : [...f.scopeIds, scopeId] }));
  const toggleEditScope = (scopeId: string) =>
    setEditForm((f) => ({ ...f, scopeIds: f.scopeIds.includes(scopeId) ? f.scopeIds.filter((x) => x !== scopeId) : [...f.scopeIds, scopeId] }));

  const createIncomplete =
    !form.clientId.trim() || form.clientId.trim().length < 3 || !form.clientName.trim() || !form.serviceNamespace.trim() || !form.redirectUris.trim();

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
        <form className="form-card" onSubmit={(e) => { e.preventDefault(); void createClient(); }} aria-label="register client">
          <div className="card-body">
            <div>
              <h3 className="font-semibold">Register a client</h3>
              <p className="hint">a confidential OIDC client (client_secret_basic) — the service exchanges code for token with id + secret</p>
            </div>

            <div className="form-grid">
              <label className="field">
                <span className="label-text">Client id *</span>
                <input className="field-input" value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} placeholder="billing-portal" autoComplete="off" />
                <span className="field-help">used in the authorization request (&amp; token endpoint auth)</span>
              </label>
              <label className="field">
                <span className="label-text">Display name *</span>
                <input className="field-input" value={form.clientName} onChange={(e) => setForm({ ...form, clientName: e.target.value })} placeholder="Billing Portal" autoComplete="off" />
              </label>
              <label className="field">
                <span className="label-text">Service namespace *</span>
                <input className="field-input" value={form.serviceNamespace} onChange={(e) => setForm({ ...form, serviceNamespace: e.target.value })} placeholder="billing" autoComplete="off" />
                <span className="field-help">its claims namespace — this client's tokens carry &lt;ns&gt;.* by default</span>
              </label>
            </div>

            <label className="field">
              <span className="label-text">Redirect URIs * <span className="field-help">(one per line)</span></span>
              <textarea
                className="field-textarea"
                value={form.redirectUris}
                onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
                placeholder={'http://localhost:5000/callback'}
                rows={2}
                autoComplete="off"
              />
              <span className="field-help">exact-match only — the callback(s) the service registered</span>
            </label>

            <div className="field">
              <span className="label-text">Claim scopes</span>
              <span className="field-help">optional widening (M:N) — the client may request any assigned scope by name to also carry that scope's services' claims; namespaces union across requested scopes. Zero = own namespace only (the default).</span>
              {scopeChecklist(form.scopeIds, toggleFormScope, 'create-scope-checklist')}
            </div>

            {formError && <p className="error" role="alert">{formError}</p>}

            <div className="form-actions">
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy || createIncomplete}>
                Register client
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
              <th>Client id</th>
              <th>Name</th>
              <th>Namespace</th>
              <th>Scopes</th>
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
                <td>
                  <code className="kbd kbd-sm">{c.serviceNamespace}</code>
                  {c.trusted && <span className="badge badge-warning badge-sm ml-1" title="trusted — may set its related users' claims via the /svc API">trusted</span>}
                </td>
                <td>
                  <div className="flex max-w-56 flex-wrap gap-1">
                    {c.scopeNames.length > 0
                      ? c.scopeNames.map((n) => (
                          <span
                            key={n}
                            className="badge badge-success badge-sm"
                            title={scopes.find((s) => s.name === n)?.services.join(', ') ?? ''}
                          >
                            {n}
                          </span>
                        ))
                      : <span className="badge badge-ghost badge-sm" title="no widening — own namespace claims only">none</span>}
                  </div>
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
        <div className="form-card">
          <div className="card-body">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold flex items-center gap-2">
                Edit <code className="kbd kbd-sm">{editing.clientId}</code>
              </h3>
              <button className="btn btn-ghost btn-xs" onClick={() => setEditing(null)}>close</button>
            </div>

            <div className="form-grid">
              <label className="field">
                <span className="label-text">Display name</span>
                <input className="field-input" value={editForm.clientName} onChange={(e) => setEditForm({ ...editForm, clientName: e.target.value })} />
              </label>
            </div>

            <label className="field">
              <span className="label-text">Redirect URIs <span className="field-help">(one per line)</span></span>
              <textarea className="field-textarea" value={editForm.redirectUris} onChange={(e) => setEditForm({ ...editForm, redirectUris: e.target.value })} rows={3} />
            </label>

            <div className="field">
              <span className="label-text">Claim scopes</span>
              <span className="field-help">requestable widening — unchecking a scope takes effect on the client's next token</span>
              {scopeChecklist(editForm.scopeIds, toggleEditScope, 'edit-scope-checklist')}
            </div>

            <div className="field">
              <span className="label-text">Trusted service</span>
              <span className="field-help">
                a trusted client may set its related users' claims directly through the /svc API (its own
                namespace, related users only) — namespace memberships stay console-only
              </span>
              <label className="label cursor-pointer justify-start gap-3">
                <input
                  type="checkbox"
                  className="toggle toggle-success toggle-sm"
                  checked={editForm.trusted}
                  onChange={(e) => setEditForm({ ...editForm, trusted: e.target.checked })}
                />
                <span className="label-text">{editForm.trusted ? 'trusted — can write user claims via API' : 'not trusted — read-only /svc access'}</span>
              </label>
            </div>

            <div className="form-actions">
              <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void saveEdit()}>Save</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>cancel</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
