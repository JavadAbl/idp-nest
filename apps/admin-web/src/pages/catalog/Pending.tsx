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
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">Pending approvals</h2>
      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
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
              <tr key={e.key} className="hover">
                <td>
                  <code className="kbd kbd-sm">{e.key}</code>
                </td>
                <td>{e.title ?? '—'}</td>
                <td>{new Date(e.syncedAt).toLocaleString()}</td>
                <td>
                  <div className="flex gap-1">
                    <button className="btn btn-success btn-xs" disabled={busy} onClick={() => void decide(e.key, 'approve')}>
                      Approve
                    </button>
                    <button className="btn btn-error btn-outline btn-xs" disabled={busy} onClick={() => void decide(e.key, 'retire')}>
                      Reject
                    </button>
                  </div>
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
      </div>
    </section>
  );
}
