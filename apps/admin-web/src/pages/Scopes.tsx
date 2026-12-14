import { useCallback, useEffect, useState } from 'react';
import { api, type NamespaceView, type ScopeView } from '../api/client.js';
import { Button, Chip, IconButton, Paper, TextField } from '@mui/material';
import { NamespacePicker } from '../components/NamespacePicker.js';
import { useToast } from '../components/Toasts.js';
import { PageHeader } from '../components/PageHeader.js';
import { DataTable, type Column } from '../components/DataTable.js';

/**
 * Scopes: named bundles of service namespaces a client may REQUEST to widen
 * its token claims (docs/06). A client's own namespace is its default claim
 * set; an assigned scope only adds its services when the client exercises
 * it — e.g. scope 'combined' (hr, sales) assigned to the hr client lets it
 * ask scope=...combined to also carry sales.* claims for that token.
 */
export function ScopesPage() {
  const [scopes, setScopes] = useState<ScopeView[]>([]);
  const [namespaces, setNamespaces] = useState<NamespaceView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { toast } = useToast();

  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState({ name: '', description: '', services: [] as string[] });
  const [formError, setFormError] = useState<string | null>(null);

  const [editing, setEditing] = useState<ScopeView | null>(null);
  const [editForm, setEditForm] = useState({ name: '', description: '', services: [] as string[] });

  const load = useCallback(async () => {
    try {
      const [scs, nss] = await Promise.all([api.scopes(), api.scopeNamespaces()]);
      setScopes(scs);
      setNamespaces(nss);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** The picker only emits bare lowercase namespaces; still guard — the
   * server rejects dotted/short shapes with a 400 and we prefer the inline
   * message over the round-trip. */
  function validServices(services: string[]): boolean {
    return services.length > 0 && services.every((s) => /^[a-z0-9-]{2,50}$/.test(s));
  }

  async function createScope() {
    setFormError(null);
    const name = form.name.trim();
    if (!/^[a-z0-9-]{2,50}$/.test(name)) { setFormError('scope name: 2-50 chars, lowercase letters/digits/dashes'); return; }
    if (!validServices(form.services)) { setFormError('pick at least one service namespace'); return; }

    setBusy(true);
    try {
      await api.createScope({ name, description: form.description.trim() || undefined, services: form.services });
      toast(`scope '${name}' created`, 'ok');
      setForm({ name: '', description: '', services: [] });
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
    if (!validServices(editForm.services)) { toast('pick at least one service namespace', 'error'); return; }
    setBusy(true);
    try {
      await api.updateScope(editing.id, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || null,
        services: editForm.services,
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

  const scopeColumns: Column<ScopeView>[] = [
    { header: 'Scope', cell: (s) => <code className="kbd kbd-sm">{s.name}</code> },
    {
      header: 'Services',
      cell: (s) => (
        <span className="flex flex-wrap gap-1">
          {s.services.map((svc) => <Chip key={svc} size="small" color="primary" variant="outlined" label={svc} />)}
        </span>
      ),
    },
    {
      header: 'Assigned clients',
      cell: (s) =>
        s.clientIds.length > 0
          ? <span className="hint">{s.clientIds.join(', ')}</span>
          : <span className="hint opacity-50">none</span>,
    },
    { header: 'Description', cell: (s) => <span className="hint">{s.description ?? '—'}</span> },
    {
      header: null,
      cell: (s) => (
        <div className="flex justify-end gap-1">
          <Button variant="text" size="small" onClick={() => { setEditing(s); setEditForm({ name: s.name, description: s.description ?? '', services: [...s.services] }); }}>edit</Button>
          <Button variant="text" color="error" size="small" disabled={busy} onClick={() => void remove(s)}>delete</Button>
        </div>
      ),
      className: 'text-right',
    },
  ];

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Scopes"
        desc="Named bundles of service namespaces a client may request to widen its token claims."
        actions={<span className="meta">{scopes.length} defined</span>}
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
        <Button variant="contained" color="secondary" size="small" onClick={() => { setShowCreate(!showCreate); setFormError(null); }} aria-expanded={showCreate}>
          + Create scope
        </Button>
      </div>

      {showCreate && (
        <Paper component="form" className="form-card" variant="outlined" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2.5 }} onSubmit={(e) => { e.preventDefault(); void createScope(); }} aria-label="create scope">
          <div>
            <h3 className="font-semibold">Create a scope</h3>
            <p className="hint">a named bundle of service namespaces — a client assigned it may request this scope to carry these services' claims in addition to its own. Assign it to clients on the Clients page (a client may hold many scopes; their namespaces union when more than one is requested).</p>
          </div>

          <div className="form-grid">
            <TextField
              label="Name *"
              size="small"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="hr-sales"
              slotProps={{ input: { autoComplete: 'off' } }}
              helperText="the string clients put in their scope= parameter"
            />
            <TextField
              label="Description"
              size="small"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="HR and Sales claims bundle"
              slotProps={{ input: { autoComplete: 'off' } }}
            />
          </div>

            <NamespacePicker
              namespaces={namespaces}
              selected={form.services}
              onChange={(services) => setForm({ ...form, services })}
              label="Service namespaces *"
              invalid={!!formError && form.services.length === 0}
            />

            {formError && <p className="error" role="alert">{formError}</p>}

          <div className="form-actions">
            <Button type="submit" variant="contained" size="small" disabled={busy || !form.name.trim() || form.services.length === 0}>
              Create scope
            </Button>
            <Button type="button" variant="text" size="small" onClick={() => { setShowCreate(false); setFormError(null); }}>
              cancel
            </Button>
          </div>
        </Paper>
      )}

      <DataTable
        columns={scopeColumns}
        rows={scopes}
        rowKey={(s) => s.id}
        emptyTitle="no scopes — create one, then assign it to clients on the Clients page (a client may hold many)"
        aria-label="scopes"
      />

      {editing && (
        <Paper className="form-card" variant="outlined" sx={{ p: 3, display: 'flex', flexDirection: 'column', gap: 2.5 }}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold flex items-center gap-2">
              Edit <code className="kbd kbd-sm">{editing.name}</code>
            </h3>
            <Button variant="text" size="small" onClick={() => setEditing(null)}>close</Button>
          </div>

          <div className="form-grid">
            <TextField
              label="Name"
              size="small"
              value={editForm.name}
              onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              helperText="clients already requesting the old name break on rename"
            />
            <TextField
              label="Description"
              size="small"
              value={editForm.description}
              onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
            />
          </div>

            <NamespacePicker
              namespaces={namespaces}
              selected={editForm.services}
              onChange={(services) => setEditForm({ ...editForm, services })}
              label="Service namespaces"
            />

            <p className="hint">edits apply to the next token — already-issued tokens die with their exp/sid</p>

          <div className="form-actions">
            <Button variant="contained" size="small" disabled={busy} onClick={() => void saveEdit()}>Save</Button>
            <Button variant="text" size="small" onClick={() => setEditing(null)}>cancel</Button>
          </div>
        </Paper>
      )}
    </section>
  );
}
