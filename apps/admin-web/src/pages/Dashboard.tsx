import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import {
  Users,
  MonitorDot,
  KeyRound,
  ListTree,
  ShieldAlert,
  ClipboardList,
} from 'lucide-react';
import { api, type SecurityEvent } from '../api/client.js';

/**
 * Dashboard (docs/15 §4) — the console's landing page: identity, access
 * and security at a glance, composed ONLY from endpoints the pages
 * already call (no new API). Each card is claim-gated with the same
 * prefix-covers rule as the sidebar: if this admin can't see the page,
 * they can't see its numbers either. Unknown-route fallback also lands
 * here instead of silently rendering the Users table.
 */

type Has = (required: string) => boolean;

interface Card {
  key: string;
  claim?: string;
  to: string;
  icon: LucideIcon;
  label: string;
  value: number | string | null;
  hint?: string;
}

function StatCard({ card }: { card: Card }) {
  const Icon = card.icon;
  return (
    <Link to={card.to} className="stat-card transition-shadow hover:shadow-md" aria-label={`${card.label}: ${card.value ?? '…'}`}>
      <div className="stat-card-body">
        <div className="flex items-center gap-2">
          <Icon className="h-4 w-4 text-base-content/50" aria-hidden />
          <span className="stat-card-label">{card.label}</span>
        </div>
        {card.value === null ? (
          <span className="loading loading-dots loading-sm text-base-content/40" aria-label="loading" />
        ) : (
          <span className="stat-card-value">{card.value}</span>
        )}
        {card.hint && <span className="stat-card-hint">{card.hint}</span>}
      </div>
    </Link>
  );
}

export function DashboardPage({ has }: { has: Has }) {
  const [userCount, setUserCount] = useState<number | null>(null);
  const [adUsers, setAdUsers] = useState<number | null>(null);
  const [sessions, setSessions] = useState<number | null>(null);
  const [onlineUsers, setOnlineUsers] = useState<number | null>(null);
  const [clients, setClients] = useState<number | null>(null);
  const [scopes, setScopes] = useState<number | null>(null);
  const [catalogApproved, setCatalogApproved] = useState<number | null>(null);
  const [alertCount, setAlertCount] = useState<number | null>(null);
  const [recent, setRecent] = useState<SecurityEvent[] | null>(null);
  const [recentError, setRecentError] = useState(false);

  const canUsers = has('idp.admin.users');
  const canSessions = has('idp.admin.sessions');
  const canClients = has('idp.admin.clients');
  const canClaims = has('idp.admin.claims');
  const canSecurity = has('idp.admin');

  useEffect(() => {
    // Each fetch fails silently for its own card — a 403 (admin without
    // the claim) or a backend hiccup just blanks that number, same
    // rule as the sidebar: no dead ends.
    if (canUsers) {
      api.users({ page: 1, pageSize: 1 })
        .then((p) => {
          setUserCount(p.totalCount);
          return api.users({ page: 1, pageSize: 1, source: 'ad' });
        })
        .then((p) => setAdUsers(p.totalCount))
        .catch(() => {
          setUserCount(null);
          setAdUsers(null);
        });
    }
    if (canSessions) {
      api.onlineSessions()
        .then((groups) => {
          setOnlineUsers(groups.length);
          setSessions(groups.reduce((n, g) => n + g.sessionCount, 0));
        })
        .catch(() => {
          setOnlineUsers(null);
          setSessions(null);
        });
    }
    if (canClients) {
      api.clients()
        .then((cs) => setClients(cs.length))
        .catch(() => setClients(null));
      api.scopes()
        .then((ss) => setScopes(ss.length))
        .catch(() => setScopes(null));
    }
    if (canClaims) {
      api.catalog()
        .then((services) =>
          setCatalogApproved(
            services.reduce((n, s) => n + s.controllers.reduce((m, c) => m + c.actions.length, 0), 0),
          ),
        )
        .catch(() => setCatalogApproved(null));
    }
    // Security strip: alert-grade events (same classes the Security page
    // highlights via tr.alert-row) + the latest audit rows.
    if (canSecurity) {
      api.securityEvents(100)
        .then((events) => {
          const alerts = events.filter((e) =>
            ['login_locked', 'token_family_revoked', 'backchannel_logout'].includes(e.type),
          );
          setAlertCount(alerts.length);
          setRecent(events.slice(0, 8));
        })
        .catch(() => {
          setAlertCount(null);
          setRecentError(true);
        });
    }
  }, [canUsers, canSessions, canClients, canClaims, canSecurity]);

  const cards: Card[] = [
    canUsers && {
      key: 'users',
      claim: 'idp.admin.users',
      to: '/users',
      icon: Users,
      label: 'Users',
      value: userCount,
      hint: adUsers !== null && userCount !== null ? `${adUsers} from AD` : undefined,
    },
    canSessions && {
      key: 'sessions',
      claim: 'idp.admin.sessions',
      to: '/sessions',
      icon: MonitorDot,
      label: 'Active sessions',
      value: sessions,
      hint: onlineUsers !== null ? `${onlineUsers} user${onlineUsers === 1 ? '' : 's'} online` : undefined,
    },
    canClients && {
      key: 'clients',
      claim: 'idp.admin.clients',
      to: '/clients',
      icon: KeyRound,
      label: 'OIDC clients',
      value: clients,
      hint: scopes !== null ? `${scopes} scope${scopes === 1 ? '' : 's'}` : undefined,
    },
    canClaims && {
      key: 'catalog',
      claim: 'idp.admin.claims',
      to: '/catalog',
      icon: ListTree,
      label: 'Catalog entries',
      value: catalogApproved,
    },
    canSecurity && {
      key: 'alerts',
      claim: 'idp.admin',
      to: '/security',
      icon: ShieldAlert,
      label: 'Security alerts',
      value: alertCount,
    },
  ].filter(Boolean) as Card[];

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Dashboard</h2>
          <p className="page-desc">
            Identity, access and security at a glance — the numbers behind the pages.
          </p>
        </div>
      </div>

      {cards.length === 0 && (
        <p className="meta">No sections available for this admin token.</p>
      )}

      {cards.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" role="list">
          {cards.map((card) => (
            <div key={card.key} role="listitem">
              <StatCard card={card} />
            </div>
          ))}
        </div>
      )}

      {/* Security attention strip: alert-grade events worth a look now. */}
      {canSecurity && alertCount !== null && alertCount > 0 && (
        <Link
          to="/security"
          className="alert alert-warning mt-6 items-center text-sm shadow-sm"
          role="alert"
        >
          <ShieldAlert className="h-4 w-4" aria-hidden />
          <span>
            {alertCount} event{alertCount === 1 ? '' : 's'} need attention — lockouts, token-family
            revocations or backchannel logout failures.
          </span>
        </Link>
      )}

      {/* Recent audit activity — the operational pulse of the dashboard. */}
      {canSecurity && recent !== null && (
        <section className="mt-8" aria-labelledby="recent-activity">
          <div className="flex items-center justify-between">
            <h2 id="recent-activity" className="flex items-center gap-2 text-lg font-semibold">
              <ClipboardList className="h-5 w-5 text-base-content/50" aria-hidden />
              Recent activity
            </h2>
            <Link to="/security" className="link link-hover link-primary text-sm">
              View all
            </Link>
          </div>
          {recent.length === 0 ? (
            <p className="meta mt-2">No audit events recorded yet.</p>
          ) : (
            <ul className="mt-3 flex flex-col gap-2">
              {recent.map((e) => (
                <li key={e.id} className="flex items-center gap-3 rounded-lg border border-base-200 bg-base-100 px-3 py-2">
                  <span className="badge badge-sm badge-ghost font-mono">{e.type}</span>
                  <span className="meta truncate">{e.username ?? e.userId ?? 'unknown'}</span>
                  <span className="hint ml-auto whitespace-nowrap">
                    {new Date(e.createdAt).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {canSecurity && recentError && (
        <p className="error mt-6" role="alert">Could not load the audit trail.</p>
      )}
    </div>
  );
}
