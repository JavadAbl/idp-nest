import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type GroupRule, type SecurityEvent } from '../api/client.js';
import { PageHeader } from '../components/PageHeader.js';
import { DataTable, type Column } from '../components/DataTable.js';
import { StatusBadge } from '../components/StatusBadge.js';
import { Button, Chip, IconButton, MenuItem, Select, TextField } from '@mui/material';
import { ShieldAlert } from 'lucide-react';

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
 * MUI conversion docs/16 phase 4; the filter select keeps its native
 * aria-label contract ('filter by event type') so label-based queries
 * still resolve.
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

  const eventColumns: Column<SecurityEvent>[] = [
    { header: 'Time', cell: (e) => new Date(e.createdAt).toLocaleString(), className: 'whitespace-nowrap' },
    { header: 'Type', cell: (e) => <code className="kbd kbd-sm">{e.type}</code> },
    { header: 'User', cell: (e) => e.userId?.slice(0, 8) ?? '—' },
    { header: 'Detail', cell: (e) => <span className="meta">{formatDetail(e.detail)}</span> },
  ];

  const ruleColumns: Column<GroupRule>[] = [
    { header: 'AD group', cell: (r) => r.groupName },
    { header: 'Claim', cell: (r) => <code className="kbd kbd-sm">{r.claimKey}</code> },
    { header: 'Approved by', cell: (r) => <span className="meta">{r.approvedBy}</span> },
    {
      header: null,
      cell: (r) => (
        <Button variant="outlined" color="error" size="small" disabled={busy} onClick={() => void removeRule(r.id)}>
          remove
        </Button>
      ),
      className: 'text-right',
    },
  ];

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Security audit"
        desc="Login attempts, lockouts, session and token revocations — the stream docs/08 audits, plus directory group→claim rules."
        actions={
          alertCount > 0 && (
            <Chip
              color="error"
              size="small"
              icon={<ShieldAlert className="h-3 w-3" aria-hidden />}
              label={`⚠ ${alertCount} alert${alertCount === 1 ? '' : 's'} in view`}
              sx={{ borderRadius: '9999px' }}
            />
          )
        }
      />
      {error && (
        <p className="error" role="alert">
          {error}{' '}
          <IconButton aria-label="dismiss error" size="small" onClick={() => setError(null)}>
            <span aria-hidden>×</span>
          </IconButton>
        </p>
      )}

      <div className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2 font-semibold">Recent events</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="small"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as string)}
            aria-label="filter by event type"
            // the popup listbox inherits the control's label for queries
            // (tests open it and read options by role)
            slotProps={{ listbox: { 'aria-label': 'filter by event type' } }}
            sx={{ minWidth: 160 }}
          >
            {types.map((t) => (
              <MenuItem key={t} value={t}>
                {t === 'all' ? 'all types' : t}
              </MenuItem>
            ))}
          </Select>
          <TextField
            size="small"
            sx={{ width: 224 }}
            placeholder="filter by user id"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            slotProps={{ input: { 'aria-label': 'filter by user id' } }}
          />
          {(typeFilter !== 'all' || userFilter) && (
            <Button
              variant="text"
              size="small"
              onClick={() => {
                setTypeFilter('all');
                setUserFilter('');
              }}
            >
              clear
            </Button>
          )}
        </div>
        <DataTable
          columns={eventColumns}
          rows={shown}
          rowKey={(e) => e.id}
          rowClassName={(e) => (ALERT_TYPES.has(e.type) ? 'alert-row' : '')}
          emptyTitle={events.length === 0 ? 'no events yet' : 'no events match the filters'}
          aria-label="recent security events"
        />
      </div>

      <div className="flex flex-col gap-3">
        <h3 className="flex items-center gap-2 font-semibold">Group rules (directory group → claim)</h3>
        <DataTable
          columns={ruleColumns}
          rows={rules}
          rowKey={(r) => r.id}
          emptyTitle="no rules — directory groups grant nothing until mapped here"
          aria-label="group rules"
        />
        <div className="flex flex-wrap items-center gap-2">
          <TextField
            size="small"
            sx={{ width: 288 }}
            placeholder="AD group (CN), matched case-insensitively"
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
          />
          <TextField
            size="small"
            sx={{ width: 288 }}
            placeholder="claim, e.g. inventory.reports.export"
            value={claimKey}
            onChange={(e) => setClaimKey(e.target.value)}
          />
          <Button
            variant="contained"
            size="small"
            disabled={busy || !groupName.trim() || !claimKey.trim()}
            onClick={() => void addRule()}
          >
            Add rule
          </Button>
        </div>
      </div>
    </section>
  );
}
