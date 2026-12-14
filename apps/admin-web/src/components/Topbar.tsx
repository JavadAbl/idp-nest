import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Menu as MenuIcon, Moon, Sun, LogOut, CircleUserRound } from 'lucide-react';
import { IconButton, ListItemButton, ListItemIcon, ListItemText, Menu, Tooltip } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';

/**
 * Topbar (docs/15 §3, MUI since docs/16 phase 5) — sticky page-context
 * bar: breadcrumb for the current section, dark-mode toggle, and the
 * signed-in admin identity with sign-out. Purely presentational; auth
 * comes from props so the shell keeps single ownership of useAuth().
 *
 * Dark mode rides MUI's useColorScheme (setMode) instead of the old
 * manual data-theme writer; the preference keeps the same localStorage
 * key ('idp-admin-theme') so existing admins don't lose their choice.
 * The toggle's aria-labels are pinned by the UI contract.
 */

const SECTION: Record<string, { section: string; page: string }> = {
  '/': { section: 'Overview', page: 'Dashboard' },
  '/users': { section: 'Identities', page: 'Users' },
  '/sessions': { section: 'Identities', page: 'Sessions' },
  '/clients': { section: 'Access', page: 'Clients' },
  '/scopes': { section: 'Access', page: 'Scopes' },
  '/bundles': { section: 'Access', page: 'Bundles' },
  '/catalog': { section: 'Access', page: 'Claim catalog' },
  '/security': { section: 'Security', page: 'Security audit' },
  '/tokens': { section: 'Security', page: 'Tokens' },
};

const THEME_KEY = 'idp-admin-theme';

export function Topbar({
  sub,
  onLogout,
  onNavToggle,
}: {
  sub: string;
  onLogout: () => void;
  /** opens the temporary nav drawer (below-lg viewports only) */
  onNavToggle?: () => void;
}) {
  const { pathname } = useLocation();
  const { mode, setMode } = useColorScheme();
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const crumbs = SECTION[pathname] ?? SECTION['/'];
  const dark = mode === 'dark';

  function toggleTheme() {
    const next = dark ? 'light' : 'dark';
    setMode(next);
    localStorage.setItem(THEME_KEY, next);
  }

  return (
    <header className="topbar">
      <div className="flex items-center gap-1">
        {/* Hamburger for the temporary nav drawer on small viewports
            (hidden on lg+, where the sidebar is permanent). */}
        {onNavToggle && (
          <IconButton
            aria-label="open navigation"
            onClick={onNavToggle}
            size="small"
            sx={{ display: { lg: 'none' } }}
          >
            <MenuIcon className="h-4 w-4" aria-hidden />
          </IconButton>
        )}
        <nav className="breadcrumbs text-sm" aria-label="Breadcrumb">
          <ul>
            <li className="opacity-60">{crumbs.section}</li>
            <li className="font-medium" aria-current="page">{crumbs.page}</li>
          </ul>
        </nav>
      </div>
      <div className="flex items-center gap-1">
        <Tooltip title={dark ? 'Switch to light mode' : 'Switch to dark mode'}>
          <IconButton
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={toggleTheme}
            size="small"
          >
            {dark ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
          </IconButton>
        </Tooltip>
        <div>
          <IconButton
            aria-label="Account menu"
            onClick={(e) => setMenuAnchor(e.currentTarget)}
            size="small"
          >
            <CircleUserRound className="h-4 w-4" aria-hidden />
          </IconButton>
          <span className="max-w-40 truncate font-normal">{sub}</span>
          <Menu
            anchorEl={menuAnchor}
            open={menuAnchor !== null}
            onClose={() => setMenuAnchor(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          >
            <ListItemButton onClick={onLogout} sx={{ minWidth: 168 }}>
              <ListItemIcon>
                <LogOut className="h-4 w-4" aria-hidden />
              </ListItemIcon>
              <ListItemText primary="Sign out" />
            </ListItemButton>
          </Menu>
        </div>
      </div>
    </header>
  );
}
