import { useCallback, useEffect, useState } from 'react';
import { api, type GroupRule, type SecurityEvent } from '../api/client.js';

/** detail arrives JSON-encoded from the API — best-effort flatten. */
function formatDetail(detail: string): string {
  try {
    const obj = JSON.parse(detail) as Record<string, unknown>;
    return Object.entries(obj)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(' ');
  } catch {
    return detail;
  }
}

/**
 * Security: the audit event stream + directory group→claim rules. Events
 * cover logins, failed logins, session revocations, token-family
 * revocations (reuse detection) — the same stream docs/08 audits.
 */
export function SecurityPage() {
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [rules, setRules] = useState<GroupRule[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [claimKey, setClaimKey] = useState('');

  const load = useCallback(async () => {
    try {
      const [e, r] = await Promise.all([api.securityEvents(50), api.groupRules()]);
      setEvents(e);
      setRules(r);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);

  async function addRule() {
    if (!groupName.trim() || !claimKey.trim()) return;
    setBusy(true);
    try {
      await api.createGroupRule(groupName.trim(), claimKey.trim());
      setGroupName('');
      setClaimKey('');
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeRule(id: string) {
    setBusy(true);
    try {
      await api.deleteGroupRule(id);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h2>Security</h2>
      {error && (
        <p className="error" role="alert">
          {error} <button onClick={() => setError(null)}>×</button>
        </p>
      )}

      <h3>Recent events</h3>
      <table>
        <thead>
          <tr>
            <th>Time</th>
            <th>Type</th>
            <th>User</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id}>
              <td>{new Date(e.createdAt).toLocaleString()}</td>
              <td>
                <code>{e.type}</code>
              </td>
              <td>{e.userId?.slice(0, 8) ?? '—'}</td>
              <td className="meta">{formatDetail(e.detail)}</td>
            </tr>
          ))}
          {events.length === 0 && (
            <tr>
              <td colSpan={4} className="meta">
                no events yet
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <h3>Group rules (directory group → claim)</h3>
      <table>
        <thead>
          <tr>
            <th>AD group</th>
            <th>Claim</th>
            <th>Approved by</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rules.map((r) => (
            <tr key={r.id}>
              <td>{r.groupName}</td>
              <td>
                <code>{r.claimKey}</code>
              </td>
              <td className="meta">{r.approvedBy}</td>
              <td>
                <button disabled={busy} className="danger" onClick={() => void removeRule(r.id)}>
                  remove
                </button>
              </td>
            </tr>
          ))}
          {rules.length === 0 && (
            <tr>
              <td colSpan={4} className="meta">
                no rules — directory groups grant nothing until mapped here
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <div className="row">
        <input placeholder="AD group (CN), matched case-insensitively" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
        <input placeholder="claim, e.g. inventory.reports.export" value={claimKey} onChange={(e) => setClaimKey(e.target.value)} />
        <button disabled={busy || !groupName.trim() || !claimKey.trim()} onClick={() => void addRule()}>
          Add rule
        </button>
      </div>
    </section>
  );
}
