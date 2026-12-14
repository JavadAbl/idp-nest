import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Moon, Sun, LogOut, CircleUserRound } from 'lucide-react';

/**
 * Topbar — sticky page-context bar (docs/15 §3): breadcrumb for the
 * current section, dark-mode toggle persisted to localStorage, and the
 * signed-in admin identity with sign-out. Purely presentational; auth
 * comes from props so the shell keeps single ownership of useAuth().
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

function initialTheme(): 'light' | 'dark' {
  const stored = localStorage.getItem(THEME_KEY);
  if (stored === 'light' || stored === 'dark') return stored;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function Topbar({ sub, onLogout }: { sub: string; onLogout: () => void }) {
  const { pathname } = useLocation();
  const [theme, setTheme] = useState<'light' | 'dark'>(initialTheme);
  const crumbs = SECTION[pathname] ?? SECTION['/'];

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  return (
    <header className="topbar">
      <nav className="breadcrumbs text-sm" aria-label="Breadcrumb">
        <ul>
          <li className="opacity-60">{crumbs.section}</li>
          <li className="font-medium" aria-current="page">{crumbs.page}</li>
        </ul>
      </nav>
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="btn btn-ghost btn-square btn-sm"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {theme === 'dark' ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
        </button>
        <div className="dropdown dropdown-end">
          <button type="button" className="btn btn-ghost btn-sm gap-2" aria-label="Account menu">
            <CircleUserRound className="h-4 w-4" aria-hidden />
            <span className="max-w-40 truncate font-normal">{sub}</span>
          </button>
          <ul className="menu dropdown-content z-50 mt-1 w-52 rounded-box border border-base-300 bg-base-100 p-2 shadow-lg">
            <li>
              <button type="button" onClick={onLogout}>
                <LogOut className="h-4 w-4" aria-hidden />
                Sign out
              </button>
            </li>
          </ul>
        </div>
      </div>
    </header>
  );
}
