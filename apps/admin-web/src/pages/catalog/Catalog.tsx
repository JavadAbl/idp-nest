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
    <section>
      <h2>Claim catalog</h2>
      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError(null)}>×</button>
        </p>
      )}
      {notice && <p className="ok" role="status">{notice}</p>}
      <table>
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
            <tr key={svc.service}>
              <td>
                <code>{svc.service}</code>
              </td>
              <td>
                {svc.controllers.map((c) => (
                  <div key={c.controller}>{c.controller}</div>
                ))}
              </td>
              <td>
                {svc.controllers.map((c) => (
                  <div key={c.controller}>
                    {c.actions.map((a) => (
                      <span key={a} className="badge active" style={{ marginRight: '0.35rem', display: 'inline-block', marginBottom: '0.25rem' }}>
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
                      disabled={busy}
                      className="danger"
                      style={{ display: 'block', marginBottom: '0.25rem' }}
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

      <div className="row">
        <input placeholder="key: service.controller.action" value={key} onChange={(e) => setKey(e.target.value)} />
        <input placeholder="title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button disabled={busy || !key.trim() || !title.trim()} onClick={() => void register()}>
          Register
        </button>
      </div>
      <p className="hint">registered entries land approved immediately; broker-promoted ones go to Pending first</p>
    </section>
  );
}
