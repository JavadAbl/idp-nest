import { useCallback, useEffect, useState } from 'react';
import { api, isValidClaimKey, type CatalogService } from '../../api/client.js';

/**
 * The claim catalog (docs/04): the authoritative tree of claim keys.
 * Admins register entries by hand (full keys only — the IdP silently skips
 * shorter ones); services promote their discovered keys via the broker,
 * which land as pending for approval instead.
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
      setNotice(`registered ${k} (approved)`);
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
      setNotice(`retired ${fullKey}`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // flat rows from the service → controller → action tree
  const rows: { fullKey: string; action: string; depth: number; controller: string; service: string }[] = [];
  for (const svc of tree) {
    for (const ctrl of svc.controllers) {
      for (const action of ctrl.actions) {
        rows.push({ service: svc.service, controller: ctrl.controller, action, fullKey: `${svc.service}.${ctrl.controller}.${action}`, depth: 0 });
      }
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
              <tr key={svc.service} className="hover">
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
                        <span key={a} className="badge badge-success badge-sm">
                          {a}
                        </span>
                      ))}
                    </div>
                  ))}
                </td>
                <td>
                  {svc.controllers.flatMap((c) =>
                    c.actions.map((a) => (
                      <button
                        key={`${c.controller}.${a}`}
                        className="btn btn-error btn-outline btn-xs block mb-1"
                        disabled={busy}
                        onClick={() => void retire(`${svc.service}.${c.controller}.${a}`)}
                      >
                        retire {a}
                      </button>
                    )),
                  )}
                </td>
              </tr>
            ))}
            {tree.length === 0 && (
              <tr>
                <td colSpan={4} className="meta">
                  empty catalog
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
      <p className="hint">registered entries land approved immediately; broker-promoted ones go to Pending first</p>
    </section>
  );
}
