import { NavLink } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import {
  LayoutDashboard,
  Users,
  MonitorDot,
  KeyRound,
  ShieldCheck,
  IdCard,
  ListTree,
  ShieldAlert,
  Fingerprint,
  LogOut,
  UsersRound,
} from 'lucide-react';
import { List, ListItem, ListItemButton, ListItemIcon, ListItemText } from '@mui/material';

/**
 * Sidebar — the pro-dashboard navigation (docs/15 §3): grouped sections
 * with lucide icons instead of the old flat text list. The nav STAYS
 * claim-gated with the exact prefix-covers semantics of App.tsx's has():
 * sections whose admin claim is missing from the token are hidden (the
 * API would 403 anyway — this avoids dead ends). MUI List since
 * docs/16 phase 6; NavLink stays the routing/active-state mechanism.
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
      { to: '/ad-groups', label: 'AD Groups', icon: UsersRound, claim: 'idp.admin.users' },
      { to: '/sessions', label: 'Sessions', icon: MonitorDot, claim: 'idp.admin.sessions' },
    ],
  },
  {
    title: 'Access',
    items: [
      { to: '/clients', label: 'Clients', icon: KeyRound, claim: 'idp.admin.clients' },
      { to: '/scopes', label: 'Scopes', icon: ShieldCheck, claim: 'idp.admin.clients' },
      { to: '/roles', label: 'Roles', icon: IdCard, claim: 'idp.admin.claims' },
      { to: '/catalog', label: 'Claim catalog', icon: ListTree, claim: 'idp.admin.claims' },
    ],
  },
  {
    title: 'Security',
    items: [
      { to: '/security', label: 'Security audit', icon: ShieldAlert },
      { to: '/tokens', label: 'Tokens', icon: Fingerprint },
      { to: '/logout', label: 'Logout', icon: LogOut },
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
          <div key={group.title}>
            <p className="sidebar-group-title">{group.title}</p>
            <List dense disablePadding sx={{ '& .MuiListItemButton-root': { borderRadius: 1, px: 1.5 } }}>
              {items.map(({ to, label, icon: Icon }) => (
                <ListItem key={to} disablePadding>
                  <ListItemButton
                    component={NavLink}
                    to={to}
                    end={to === '/'}
                    sx={{
                      py: 0.75,
                      // active route: primary tint + primary text — reads on
                      // the theme-matching sidebar in both schemes (the old
                      // action.selected grey had no contrast signal)
                      '&.active': {
                        bgcolor: 'rgba(var(--mui-palette-primary-mainChannel) / 0.12)',
                        '&, & .MuiListItemText-primary': { color: 'primary.main', fontWeight: 600 },
                      },
                    }}
                  >
                    <ListItemIcon sx={{ minWidth: 32 }}>
                      <Icon className="h-4 w-4" aria-hidden />
                    </ListItemIcon>
                    <ListItemText
                      primary={label}
                      slotProps={{ primary: { sx: { fontSize: 14 } } }}
                    />
                  </ListItemButton>
                </ListItem>
              ))}
            </List>
          </div>
        );
      })}
    </nav>
  );
}
