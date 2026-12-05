import { useCallback, useEffect, useMemo, useState } from 'react';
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

/** Event types worth an admin's immediate attention (docs/08):
 *  lockouts = attack in progress, family revocation = refresh-token reuse
 *  detected, backchannel failure = a service still trusts a dead session. */
const ALERT_TYPES = new Set(['login_locked', 'token_family_revoked', 'backchannel_logout']);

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
  const [typeFilter, setTypeFilter] = useState('all');
  const [userFilter, setUserFilter] = useState('');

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

  // Derived client-side (the stream is capped at 50): distinct types from
  // the data itself, so the filter never drifts from what the IdP emits.
  const types = useMemo(
    () => ['all', ...new Set(events.map((e) => e.type))].sort((a, b) => (a === 'all' ? -1 : b === 'all' ? 1 : a.localeCompare(b))),
    [events],
  );
  const shown = useMemo(
    () =>
      events.filter(
        (e) =>
          (typeFilter === 'all' || e.type === typeFilter) &&
          (!userFilter.trim() || (e.userId ?? '').toLowerCase().includes(userFilter.trim().toLowerCase())),
      ),
    [events, typeFilter, userFilter],
  );
  const alertCount = useMemo(() => shown.filter((e) => ALERT_TYPES.has(e.type)).length, [shown]);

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
    <section className="flex flex-col gap-4">
      <h2 className="text-xl font-bold">Security</h2>
      {error && (
        <p className="error" role="alert">
          {error} <button className="btn btn-ghost btn-xs" onClick={() => setError(null)}>×</button>
        </p>
      )}

      <h3 className="font-semibold text-lg flex items-center gap-2 flex-wrap">
        Recent events
        {alertCount > 0 && (
          <span className="badge badge-error badge-sm">⚠ {alertCount} alert{alertCount === 1 ? '' : 's'} in view</span>
        )}
      </h3>
      <div className="flex flex-wrap gap-2 items-center">
        <select className="select select-bordered select-sm" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} aria-label="filter by event type">
          {types.map((t) => (
            <option key={t} value={t}>
              {t === 'all' ? 'all types' : t}
            </option>
          ))}
        </select>
        <input
          className="input input-bordered input-sm w-56"
          placeholder="filter by user id"
          value={userFilter}
          onChange={(e) => setUserFilter(e.target.value)}
          aria-label="filter by user id"
        />
        {(typeFilter !== 'all' || userFilter) && (
          <button
            className="btn btn-ghost btn-xs"
            onClick={() => {
              setTypeFilter('all');
              setUserFilter('');
            }}
          >
            clear
          </button>
        )}
      </div>
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
          <thead>
            <tr>
              <th>Time</th>
              <th>Type</th>
              <th>User</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((e) => (
              <tr key={e.id} className={ALERT_TYPES.has(e.type) ? 'alert-row' : 'hover'}>
                <td>{new Date(e.createdAt).toLocaleString()}</td>
                <td>
                  <code className="kbd kbd-sm">{e.type}</code>
                </td>
                <td>{e.userId?.slice(0, 8) ?? '—'}</td>
                <td className="meta">{formatDetail(e.detail)}</td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={4} className="meta">
                  {events.length === 0 ? 'no events yet' : 'no events match the filters'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h3 className="font-semibold text-lg">Group rules (directory group → claim)</h3>
      <div className="overflow-x-auto rounded-box border border-base-300 bg-base-100">
        <table className="table table-sm">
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
              <tr key={r.id} className="hover">
                <td>{r.groupName}</td>
                <td>
                  <code className="kbd kbd-sm">{r.claimKey}</code>
                </td>
                <td className="meta">{r.approvedBy}</td>
                <td>
                  <button className="btn btn-error btn-outline btn-xs" disabled={busy} onClick={() => void removeRule(r.id)}>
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
      </div>
      <div className="flex flex-wrap gap-2 items-center">
        <input className="input input-bordered input-sm w-72" placeholder="AD group (CN), matched case-insensitively" value={groupName} onChange={(e) => setGroupName(e.target.value)} />
        <input className="input input-bordered input-sm w-72" placeholder="claim, e.g. inventory.reports.export" value={claimKey} onChange={(e) => setClaimKey(e.target.value)} />
        <button className="btn btn-primary btn-sm" disabled={busy || !groupName.trim() || !claimKey.trim()} onClick={() => void addRule()}>
          Add rule
        </button>
      </div>
    </section>
  );
}
