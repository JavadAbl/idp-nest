import { useCallback, useEffect, useState } from 'react';
import { api, type ClientBrokerKeyView, type ClientSecretView, type OidcClientView, type ScopeView } from '../api/client.js';
import { Alert, Box, Button, Checkbox, Chip, Divider, FormControlLabel, IconButton, Paper, Switch, TextField } from '@mui/material';
import { useToast } from '../components/Toasts.js';
import { PageHeader } from '../components/PageHeader.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { Modal } from '../components/Modal.js';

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
  // one-time brokerKey reveal (rotate) — separate from the OIDC secret
  const [brokerKey, setBrokerKey] = useState<ClientBrokerKeyView | null>(null);

  // create form
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({
    clientId: '',
    clientName: '',
    serviceNamespace: '',
    redirectUris: '',
    postLogoutRedirectUris: '',
    backchannelLogoutUris: '',
    scopeIds: [] as string[],
  });
  const [formError, setFormError] = useState<string | null>(null);

  // edit drawer
  const [editing, setEditing] = useState<OidcClientView | null>(null);
  const [editForm, setEditForm] = useState({
    clientName: '',
    redirectUris: '',
    postLogoutRedirectUris: '',
    backchannelLogoutUris: '',
    scopeIds: [] as string[],
    trusted: false,
  });
  const [editError, setEditError] = useState<string | null>(null);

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

  /** Optional URI list: empty text means "no URIs" (valid); a bad line is null. */
  function parseOptionalUris(raw: string): string[] | null {
    const uris = raw.split('\n').map((u) => u.trim()).filter(Boolean);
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
    const postLogout = parseOptionalUris(form.postLogoutRedirectUris);
    if (!postLogout) { setFormError('post-logout redirect URIs: one absolute http(s) URL per line'); return; }
    const backchannel = parseOptionalUris(form.backchannelLogoutUris);
    if (!backchannel) { setFormError('backchannel logout URIs: one absolute http(s) URL per line'); return; }

    setBusy(true);
    try {
      const created = await api.createClient({
        clientId,
        clientName: form.clientName.trim(),
        serviceNamespace: form.serviceNamespace.trim(),
        redirectUris: uris,
        ...(postLogout.length > 0 ? { postLogoutRedirectUris: postLogout } : {}),
        ...(backchannel.length > 0 ? { backchannelLogoutUris: backchannel } : {}),
        ...(form.scopeIds.length > 0 ? { scopeIds: form.scopeIds } : {}),
      });
      setSecret(created); // one-time reveal (secret + brokerKey)
      toast(`client '${created.clientId}' registered — copy the secret now, it won't be shown again`, 'ok');
      setForm({ clientId: '', clientName: '', serviceNamespace: '', redirectUris: '', postLogoutRedirectUris: '', backchannelLogoutUris: '', scopeIds: [] });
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

  async function rotateBrokerKey(id: string, clientId: string) {
    if (!window.confirm(`Rotate the broker key for '${clientId}'? The old key stops verifying immediately.`)) return;
    setBusy(true);
    try {
      const rotated = await api.rotateBrokerKey(id);
      setBrokerKey(rotated);
      toast(`broker key rotated for '${clientId}' — copy the new key now`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function openEdit(c: OidcClientView) {
    setEditing(c);
    setEditError(null);
    setEditForm({
      clientName: c.clientName,
      redirectUris: c.redirectUris.join('\n'),
      postLogoutRedirectUris: c.postLogoutRedirectUris.join('\n'),
      backchannelLogoutUris: c.backchannelLogoutUris.join('\n'),
      scopeIds: [...c.scopeIds],
      trusted: c.trusted,
    });
  }

  async function saveEdit() {
    if (!editing) return;
    setEditError(null);
    const uris = parseUris(editForm.redirectUris);
    if (!uris) { setEditError('redirect URIs: one absolute http(s) URL per line'); return; }
    const postLogout = parseOptionalUris(editForm.postLogoutRedirectUris);
    if (!postLogout) { setEditError('post-logout redirect URIs: one absolute http(s) URL per line'); return; }
    const backchannel = parseOptionalUris(editForm.backchannelLogoutUris);
    if (!backchannel) { setEditError('backchannel logout URIs: one absolute http(s) URL per line'); return; }
    setBusy(true);
    try {
      await api.updateClient(editing.id, {
        clientName: editForm.clientName.trim(),
        redirectUris: uris,
        postLogoutRedirectUris: postLogout,
        backchannelLogoutUris: backchannel,
        scopeIds: editForm.scopeIds, // [] clears all — own namespace only
        trusted: editForm.trusted, // flips the /svc claims-write gate
      });
      toast(`client '${editing.clientId}' updated`, 'ok');
      setEditing(null);
      await load();
    } catch (err) {
      setEditError((err as Error).message);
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
              <Checkbox
                size="small"
                checked={on}
                onChange={() => onToggle(s.id)}
                slotProps={{ input: { 'aria-label': `assign scope ${s.name}` } }}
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

  const clientColumns: Column<OidcClientView>[] = [
    { header: 'Client id', cell: (c) => <code className="kbd kbd-sm">{c.clientId}</code> },
    { header: 'Name', cell: (c) => c.clientName },
    {
      header: 'Namespace',
      cell: (c) => (
        <>
          <code className="kbd kbd-sm">{c.serviceNamespace}</code>
          {c.trusted && <Chip size="small" color="warning" className="ml-1" label="trusted" title="trusted — may set its related users' claims via the /svc API" /> }
        </>
      ),
    },
    {
      header: 'Scopes',
      cell: (c) => (
        <div className="flex max-w-56 flex-wrap gap-1">
          {c.scopeNames.length > 0
            ? c.scopeNames.map((n) => (
                <Chip
                  key={n}
                  size="small"
                  color="success"
                  variant="outlined"
                  label={n}
                  title={scopes.find((s) => s.name === n)?.services.join(', ') ?? ''}
                />
              ))
            : <Chip size="small" label="none" title="no widening — own namespace claims only" /> }
        </div>
      ),
    },
    { header: 'Redirect URIs', cell: (c) => <span className="hint break-all">{c.redirectUris.join(', ')}</span>, className: 'max-w-64' },
    { header: 'Created', cell: (c) => <span className="hint">{new Date(c.createdAt).toLocaleDateString()}</span>, className: 'whitespace-nowrap' },
    {
      header: null,
      cell: (c) => (
        <div className="flex justify-end gap-1">
          <Button variant="text" size="small" onClick={() => openEdit(c)}>edit</Button>
          <Button variant="text" size="small" disabled={busy} onClick={() => void rotate(c.id, c.clientId)}>rotate secret</Button>
          <Button variant="text" size="small" disabled={busy} onClick={() => void rotateBrokerKey(c.id, c.clientId)}>rotate broker key</Button>
        </div>
      ),
      className: 'text-right',
    },
  ];

  return (
    <section className="flex flex-col gap-3">
      <PageHeader
        title="Clients"
        actions={
          <Button variant="contained" color="secondary" size="small" onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
            + Register client
          </Button>
        }
      />

      {secret && (
        <Alert severity="warning" role="alertdialog" aria-label="client secret" icon={false} sx={{ alignItems: 'flex-start' }}>
          <Box className="flex w-full flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">
                Secret for <code className="kbd kbd-sm">{secret.clientId}</code>
              </h3>
              <Button variant="text" size="small" onClick={() => setSecret(null)}>dismiss</Button>
            </div>
            <p className="hint">shown once — copy it now; the IdP will never return it again</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="secret">{secret.clientSecret}</code>
              <Button variant="contained" size="small" onClick={() => void copySecret(secret.clientSecret)}>Copy</Button>
            </div>
            {secret.brokerKey && (
              <>
                <p className="hint">brokerKey — HMAC key for signing broker events (also shown once)</p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="secret">{secret.brokerKey}</code>
                  <Button variant="contained" size="small" onClick={() => void copySecret(secret.brokerKey!)}>Copy</Button>
                </div>
              </>
            )}
          </Box>
        </Alert>
      )}

      {brokerKey && (
        <Alert severity="warning" role="alertdialog" aria-label="broker key" icon={false} sx={{ alignItems: 'flex-start' }}>
          <Box className="flex w-full flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">
                Broker key for <code className="kbd kbd-sm">{brokerKey.clientId}</code>
              </h3>
              <Button variant="text" size="small" onClick={() => setBrokerKey(null)}>dismiss</Button>
            </div>
            <p className="hint">shown once — copy it now; the IdP will never return it again</p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="secret">{brokerKey.brokerKey}</code>
              <Button variant="contained" size="small" onClick={() => void copySecret(brokerKey.brokerKey)}>Copy</Button>
            </div>
          </Box>
        </Alert>
      )}

      {error && (
        <p className="error" role="alert">
          {error}{' '}
          <IconButton aria-label="dismiss error" size="small" onClick={() => setError(null)}>
            <span aria-hidden>×</span>
          </IconButton>
        </p>
      )}

      {showCreate && (
        <Paper component="form" className="form-card" variant="outlined" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2.5 }} onSubmit={(e) => { e.preventDefault(); void createClient(); }} aria-label="register client">
          <div>
            <h3 className="font-semibold">Register a client</h3>
            <p className="hint">a confidential OIDC client (client_secret_basic) — the service exchanges code for token with id + secret</p>
          </div>

          <div className="form-grid">
            <TextField
              label="Client id *"
              size="small"
              value={form.clientId}
              onChange={(e) => setForm({ ...form, clientId: e.target.value })}
              placeholder="billing-portal"
              slotProps={{ input: { autoComplete: 'off' } }}
              helperText="used in the authorization request (& token endpoint auth)"
            />
            <TextField
              label="Display name *"
              size="small"
              value={form.clientName}
              onChange={(e) => setForm({ ...form, clientName: e.target.value })}
              placeholder="Billing Portal"
              slotProps={{ input: { autoComplete: 'off' } }}
            />
            <TextField
              label="Service namespace *"
              size="small"
              value={form.serviceNamespace}
              onChange={(e) => setForm({ ...form, serviceNamespace: e.target.value })}
              placeholder="billing"
              slotProps={{ input: { autoComplete: 'off' } }}
              helperText="its claims namespace — this client's tokens carry <ns>.* by default"
            />
          </div>

          <TextField
            label="Redirect URIs * (one per line)"
            size="small"
            multiline
            minRows={2}
            value={form.redirectUris}
            onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
            placeholder="http://localhost:5000/callback"
            slotProps={{ input: { autoComplete: 'off' } }}
            helperText="exact-match only — the callback(s) the service registered"
          />

          <TextField
            label="Post-logout redirect URIs (one per line)"
            size="small"
            multiline
            minRows={2}
            value={form.postLogoutRedirectUris}
            onChange={(e) => setForm({ ...form, postLogoutRedirectUris: e.target.value })}
            placeholder="http://localhost:5000/"
            slotProps={{ input: { autoComplete: 'off' } }}
            helperText="optional — where the browser lands after RP-initiated logout (must match exactly)"
          />

          <TextField
            label="Backchannel logout URIs (one per line)"
            size="small"
            multiline
            minRows={2}
            value={form.backchannelLogoutUris}
            onChange={(e) => setForm({ ...form, backchannelLogoutUris: e.target.value })}
            placeholder="http://localhost:5000/oidc/backchannel-logout"
            slotProps={{ input: { autoComplete: 'off' } }}
            helperText="optional — the IdP POSTs a signed logout_token here when a session dies"
          />

            <div className="field">
              <span className="label-text">Claim scopes</span>
              <span className="field-help">optional widening (M:N) — the client may request any assigned scope by name to also carry that scope's services' claims; namespaces union across requested scopes. Zero = own namespace only (the default).</span>
              {scopeChecklist(form.scopeIds, toggleFormScope, 'create-scope-checklist')}
            </div>

            {formError && <p className="error" role="alert">{formError}</p>}

          <div className="form-actions">
            <Button type="submit" variant="contained" size="small" disabled={busy || createIncomplete}>
              Register client
            </Button>
            <Button type="button" variant="text" size="small" onClick={() => { setShowCreate(false); setFormError(null); }}>
              cancel
            </Button>
          </div>
        </Paper>
      )}

      {/* Result caption: the count describes the grid, so it sits on it
          (the Users footer convention) — not in the header row. */}
      <p className="meta">{clients.length} registered</p>

      <DataTable
        columns={clientColumns}
        rows={clients}
        rowKey={(c) => c.id}
        emptyTitle="no clients registered — register one to let a service authenticate"
        aria-label="oidc clients"
      />

      {editing && (
        <Modal
          title={`Edit ${editing.clientId}`}
          description={`service namespace ${editing.serviceNamespace} — fixed at registration; everything below is editable`}
          size="lg"
          onClose={() => setEditing(null)}
          footer={
            <>
              <Button variant="contained" size="small" disabled={busy} onClick={() => void saveEdit()}>Save changes</Button>
              <Button variant="text" size="small" onClick={() => setEditing(null)}>cancel</Button>
            </>
          }
        >
          {/* identity is read-only on purpose: clientId/namespace are the
              anchor of every issued token and claim, so they show as
              context, never as inputs */}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
            <Chip size="small" variant="outlined" className="font-mono" label={`client id: ${editing.clientId}`} />
            <Chip size="small" variant="outlined" className="font-mono" label={`namespace: ${editing.serviceNamespace}`} />
          </Box>

          <TextField
            label="Display name"
            size="small"
            value={editForm.clientName}
            onChange={(e) => setEditForm({ ...editForm, clientName: e.target.value })}
            helperText="what users see on the consent screen"
          />

          <TextField
            label="Redirect URIs (one per line)"
            size="small"
            multiline
            minRows={3}
            value={editForm.redirectUris}
            onChange={(e) => setEditForm({ ...editForm, redirectUris: e.target.value })}
            helperText="one absolute http(s) URL per line — the flow rejects anything else"
          />

          <TextField
            label="Post-logout redirect URIs (one per line)"
            size="small"
            multiline
            minRows={2}
            value={editForm.postLogoutRedirectUris}
            onChange={(e) => setEditForm({ ...editForm, postLogoutRedirectUris: e.target.value })}
            helperText="optional — registered targets for RP-initiated logout"
          />

          <TextField
            label="Backchannel logout URIs (one per line)"
            size="small"
            multiline
            minRows={2}
            value={editForm.backchannelLogoutUris}
            onChange={(e) => setEditForm({ ...editForm, backchannelLogoutUris: e.target.value })}
            helperText="optional — the IdP POSTs logout_token here when a session dies"
          />

          <Divider />

          <div className="field">
            <span className="label-text">Claim scopes</span>
            <span className="field-help">requestable widening — unchecking a scope takes effect on the client's next token</span>
            {scopeChecklist(editForm.scopeIds, toggleEditScope, 'edit-scope-checklist')}
          </div>

          <Divider />

          <div className="field">
            <span className="label-text">Trusted service</span>
            <span className="field-help">
              a trusted client may set its related users' claims directly through the /svc API (its own
              namespace, related users only) — namespace memberships stay console-only
            </span>
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  color="success"
                  checked={editForm.trusted}
                  onChange={(e) => setEditForm({ ...editForm, trusted: e.target.checked })}
                  // role=checkbox (not MUI's default 'switch') keeps the
                  // accessible name query and semantics of the old
                  // checkbox-based toggle; the state-describing label
                  // text is the tests' hook.
                  slotProps={{ input: { role: 'checkbox' } }}
                />
              }
              label={editForm.trusted ? 'trusted — can write user claims via API' : 'not trusted — read-only /svc access'}
              sx={{ mt: 1 }}
            />
          </div>

          {editError && <Alert severity="error" role="alert">{editError}</Alert>}
        </Modal>
      )}
    </section>
  );
}
