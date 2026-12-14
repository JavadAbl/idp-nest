import { NavLink } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import {
  LayoutDashboard,
  Users,
  MonitorDot,
  KeyRound,
  ShieldCheck,
  Package,
  ListTree,
  ShieldAlert,
  Fingerprint,
} from 'lucide-react';

/**
 * Sidebar — the pro-dashboard navigation (docs/15 §3): grouped sections
 * with lucide icons instead of the old flat text list. The nav STAYS
 * claim-gated with the exact prefix-covers semantics of App.tsx's has():
 * sections whose admin claim is missing from the token are hidden (the
 * API would 403 anyway — this avoids dead ends).
 */

type NavItem = { to: string; label: string; icon: LucideIcon; claim?: string };
type NavGroup = { title: string; items: NavItem[] };

const GROUPS: NavGroup[] = [
  {
    title: 'Overview',
    items: [{ to: '/', label: 'Dashboard', icon: LayoutDashboard }],
  },
  {
    title: 'Identities',
    items: [
      { to: '/users', label: 'Users', icon: Users, claim: 'idp.admin.users' },
      { to: '/sessions', label: 'Sessions', icon: MonitorDot, claim: 'idp.admin.sessions' },
    ],
  },
  {
    title: 'Access',
    items: [
      { to: '/clients', label: 'Clients', icon: KeyRound, claim: 'idp.admin.clients' },
      { to: '/scopes', label: 'Scopes', icon: ShieldCheck, claim: 'idp.admin.clients' },
      { to: '/bundles', label: 'Bundles', icon: Package, claim: 'idp.admin.claims' },
      { to: '/catalog', label: 'Claim catalog', icon: ListTree, claim: 'idp.admin.claims' },
    ],
  },
  {
    title: 'Security',
    items: [
      { to: '/security', label: 'Security audit', icon: ShieldAlert },
      { to: '/tokens', label: 'Tokens', icon: Fingerprint },
    ],
  },
];

export function Sidebar({ has }: { has: (required: string) => boolean }) {
  return (
    <nav className="flex flex-col gap-4" aria-label="Main navigation">
      {GROUPS.map((group) => {
        const items = group.items.filter((item) => !item.claim || has(item.claim));
        if (items.length === 0) return null;
        return (
          <div key={group.title} role="list">
            <p className="sidebar-group-title">{group.title}</p>
            <ul className="menu menu-sm w-full gap-1 p-0" role="list">
              {items.map(({ to, label, icon: Icon }) => (
                <li key={to} role="listitem">
                  <NavLink
                    to={to}
                    end={to === '/'}
                    className={({ isActive }: { isActive: boolean }) => (isActive ? 'menu-active' : '')}
                  >
                    <Icon className="h-4 w-4" aria-hidden />
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
