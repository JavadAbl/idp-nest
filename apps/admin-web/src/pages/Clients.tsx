import { useCallback, useEffect, useState } from 'react';
import { api, type ClientSecretView, type OidcClientView } from '../api/client.js';
import { useToast } from '../components/Toasts.js';

/**
 * Clients: register relying services and manage their credentials —
 * the "which services may authenticate" surface (docs/06). Secrets are
 * generated server-side and shown EXACTLY ONCE (create / rotate), the
 * same UX as GitHub PATs; the list never contains them.
 */
export function ClientsPage() {
  const [clients, setClients] = useState<OidcClientView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  // one-time secret reveal (create or rotate) — dismissed by the admin
  const [secret, setSecret] = useState<ClientSecretView | null>(null);

  // create form
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ clientId: '', clientName: '', serviceNamespace: '', redirectUris: '' });
  const [formError, setFormError] = useState<string | null>(null);

  // edit drawer
  const [editing, setEditing] = useState<OidcClientView | null>(null);
  const [editForm, setEditForm] = useState({ clientName: '', redirectUris: '' });

  const load = useCallback(async () => {
    try {
      setClients(await api.clients());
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
      });
      setSecret(created); // one-time reveal
      toast(`client '${created.clientId}' registered — copy the secret now, it won't be shown again`, 'ok');
      setForm({ clientId: '', clientName: '', serviceNamespace: '', redirectUris: '' });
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
    setEditForm({ clientName: c.clientName, redirectUris: c.redirectUris.join('\n') });
  }

  async function saveEdit() {
    if (!editing) return;
    const uris = parseUris(editForm.redirectUris);
    if (!uris) { toast('redirect URIs: one absolute http(s) URL per line', 'error'); return; }
    setBusy(true);
    try {
      await api.updateClient(editing.id, { clientName: editForm.clientName.trim(), redirectUris: uris });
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
    <section>
      <h2>Clients <span className="meta">{clients.length} registered</span></h2>

      {secret && (
        <div className="drawer" role="alertdialog" aria-label="client secret">
          <h3>
            Secret for <code>{secret.clientId}</code>{' '}
            <button className="link" onClick={() => setSecret(null)}>dismiss</button>
          </h3>
          <p className="hint">shown once — copy it now; the IdP will never return it again</p>
          <div className="row">
            <code className="secret">{secret.clientSecret}</code>
            <button onClick={() => void copySecret(secret.clientSecret)}>Copy</button>
          </div>
        </div>
      )}

      {error && (
        <p className="error" role="alert">
          {error} <button className="link" onClick={() => setError(null)}>×</button>
        </p>
      )}

      <div className="row">
        <button onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
          + Register client
        </button>
      </div>

      {showCreate && (
        <form className="drawer" onSubmit={(e) => { e.preventDefault(); void createClient(); }} aria-label="register client">
          <h3>Register a client</h3>
          <p className="hint">a confidential OIDC client (client_secret_basic) — the service exchanges code for token with id + secret</p>
          <div className="row">
            <label>
              Client id *
              <input value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} placeholder="billing-portal" autoComplete="off" />
            </label>
            <label>
              Display name *
              <input value={form.clientName} onChange={(e) => setForm({ ...form, clientName: e.target.value })} placeholder="Billing Portal" autoComplete="off" />
            </label>
            <label>
              Service namespace *
              <input value={form.serviceNamespace} onChange={(e) => setForm({ ...form, serviceNamespace: e.target.value })} placeholder="billing" autoComplete="off" />
            </label>
          </div>
          <label>
            Redirect URIs * (one per line)
            <textarea
              value={form.redirectUris}
              onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
              placeholder={'http://localhost:5000/callback'}
              rows={2}
              autoComplete="off"
            />
          </label>
          {formError && <p className="error" role="alert">{formError}</p>}
          <div className="row">
            <button type="submit" disabled={busy || !form.clientId.trim() || !form.clientName.trim() || !form.serviceNamespace.trim() || !form.redirectUris.trim()}>
              Register client
            </button>
          </div>
        </form>
      )}

      <table>
        <thead>
          <tr>
            <th>Client id</th>
            <th>Name</th>
            <th>Namespace</th>
            <th>Redirect URIs</th>
            <th>Created</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {clients.map((c) => (
            <tr key={c.id}>
              <td><code>{c.clientId}</code></td>
              <td>{c.clientName}</td>
              <td><code>{c.serviceNamespace}</code></td>
              <td className="hint">{c.redirectUris.join(', ')}</td>
              <td className="hint">{new Date(c.createdAt).toLocaleDateString()}</td>
              <td>
                <div className="row">
                  <button className="link" onClick={() => openEdit(c)}>edit</button>
                  <button className="link danger" disabled={busy} onClick={() => void rotate(c.id, c.clientId)}>rotate secret</button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {clients.length === 0 && <p className="meta">no clients registered — register one to let a service authenticate</p>}

      {editing && (
        <div className="drawer">
          <h3>
            <code>{editing.clientId}</code>{' '}
            <button className="link" onClick={() => setEditing(null)}>close</button>
          </h3>
          <label>
            Display name
            <input value={editForm.clientName} onChange={(e) => setEditForm({ ...editForm, clientName: e.target.value })} />
          </label>
          <label>
            Redirect URIs (one per line)
            <textarea value={editForm.redirectUris} onChange={(e) => setEditForm({ ...editForm, redirectUris: e.target.value })} rows={3} />
          </label>
          <div className="row">
            <button disabled={busy} onClick={() => void saveEdit()}>Save</button>
            <button className="link" onClick={() => setEditing(null)}>cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}
