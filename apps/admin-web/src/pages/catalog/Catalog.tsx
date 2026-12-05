import { useCallback, useEffect, useState } from 'react';
import { api, isValidClaimKey, type CatalogService } from '../../api/client.js';

/**
 * The claim catalog (docs/04): the authoritative list of grantable claims.
 *
 * Two ways an entry gets here, distinguished by its `source` badge:
 * - **service** (source 'broker'): the client pushed its catalog on the broker
 *   at startup. The client sends BARE `controller/action` claims and the IdP
 *   prefixes them with the service name from the verified client row. When a
 *   client stops declaring a claim, reconciliation retires it.
 * - **admin** / **seed**: registered by hand here, or by the seeder.
 *
 * There is no approval step. Being in this catalog only makes a claim
 * GRANTABLE — you grant it to a user in the Users drawer.
 */
export function CatalogPage() {
  const [tree, setTree] = useState<CatalogService[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setTree(await api.catalog());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function register() {
    const k = key.trim();
    if (!k || !title.trim()) return;
    if (!isValidClaimKey(k) || k.split('.').length !== 3) {
      setError('full keys only: service.controller.action');
      return;
    }
    setBusy(true);
    try {
      await api.registerCatalogEntries([{ key: k, title: title.trim() }]);
      setNotice(`registered ${k}`);
      setKey('');
      setTitle('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function retire(fullKey: string) {
    setBusy(true);
    try {
      await api.retireCatalogEntry(fullKey);
      setNotice(`retired ${fullKey} — it is no longer grantable (existing grants kept for audit)`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">Claim catalog</h2>
      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}
      {notice && <p className="ok" role="status">{notice}</p>}
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>Service</th>
              <th>Controller</th>
              <th>Actions</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {tree.map((svc) => (
              <tr key={svc.service} className="hover align-top">
                <td>
                  <code className="kbd kbd-sm">{svc.service}</code>
                </td>
                <td>
                  {svc.controllers.map((c) => (
                    <div key={c.controller}>{c.controller}</div>
                  ))}
                </td>
                <td>
                  {svc.controllers.map((c) => (
                    <div key={c.controller} className="flex flex-wrap gap-1 mb-1">
                      {c.actions.map((a) => (
                        <span
                          key={a.action}
                          className={`badge badge-sm ${a.source === 'broker' ? 'badge-info' : 'badge-success'}`}
                          title={
                            a.source === 'broker'
                              ? `declared by the ${svc.service} client's catalog sync`
                              : `registered by ${a.source}`
                          }
                        >
                          {a.action}
                          <span className="opacity-60 ml-1">
                            {a.source === 'broker' ? 'service' : a.source}
                          </span>
                        </span>
                      ))}
                    </div>
                  ))}
                </td>
                <td>
                  {svc.controllers.flatMap((c) =>
                    c.actions.map((a) => (
                      <button
                        key={`${c.controller}.${a.action}`}
                        className="btn btn-error btn-outline btn-xs block mb-1"
                        disabled={busy}
                        onClick={() => void retire(`${svc.service}.${c.controller}.${a.action}`)}
                      >
                        retire {a.action}
                      </button>
                    )),
                  )}
                </td>
              </tr>
            ))}
            {tree.length === 0 && (
              <tr>
                <td colSpan={4} className="meta">
                  empty catalog — services declare claims by pushing their catalog on the broker at startup
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <input className="input input-bordered input-sm w-64" placeholder="key: service.controller.action" value={key} onChange={(e) => setKey(e.target.value)} />
        <input className="input input-bordered input-sm w-48" placeholder="title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button className="btn btn-primary btn-sm" disabled={busy || !key.trim() || !title.trim()} onClick={() => void register()}>
          Register
        </button>
      </div>
      <p className="hint">
        entries are grantable as soon as they appear — no approval step. Registering here is for claims no
        client declares; client-declared ones arrive automatically.
      </p>
    </section>
  );
}
