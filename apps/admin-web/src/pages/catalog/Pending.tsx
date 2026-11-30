import { useCallback, useEffect, useState } from 'react';
import { api, type PendingCatalogEntry } from '../../api/client.js';

/**
 * The service-promoted queue (docs/09 Phase 3): services scan their
 * @RequireClaim decorators and publish them; they sit here until an admin
 * approves — nothing reaches the catalog (or tokens) without a human.
 */
export function PendingPage() {
  const [entries, setEntries] = useState<PendingCatalogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setEntries(await api.pendingCatalog());
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(key: string, action: 'approve' | 'retire') {
    setBusy(true);
    try {
      if (action === 'approve') await api.approveCatalogEntry(key);
      else await api.retireCatalogEntry(key); // retiring a pending entry = reject
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Pending approvals</h2>
      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError(null)}>×</button>
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>Key</th>
            <th>Title</th>
            <th>Synced</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.key}>
              <td>
                <code>{e.key}</code>
              </td>
              <td>{e.title ?? '—'}</td>
              <td>{new Date(e.syncedAt).toLocaleString()}</td>
              <td className="row" style={{ border: 'none' }}>
                <button disabled={busy} onClick={() => void decide(e.key, 'approve')}>
                  Approve
                </button>
                <button disabled={busy} className="danger" onClick={() => void decide(e.key, 'retire')}>
                  Reject
                </button>
              </td>
            </tr>
          ))}
          {entries.length === 0 && (
            <tr>
              <td colSpan={4} className="meta">
                nothing pending — services with @RequireClaim promote entries here automatically
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
