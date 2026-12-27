import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { Box, Button, Drawer as MuiDrawer } from '@mui/material';
import { useAuth } from './auth/AuthContext.js';
import { ConsoleThemeProvider } from './theme.js';
import { LoginPage } from './pages/Login.js';
import { DashboardPage } from './pages/Dashboard.js';
import { UsersPage } from './pages/Users.js';
import { ClientsPage } from './pages/Clients.js';
import { ScopesPage } from './pages/Scopes.js';
import { RolesPage } from './pages/Roles.js';
import { SessionsPage } from './pages/Sessions.js';
import { CatalogPage } from './pages/catalog/Catalog.js';
import { SecurityPage } from './pages/Security.js';
import { AdGroupsPage } from './pages/AdGroups.js';
import { TokensPage } from './pages/Tokens.js';
import { LogoutPage } from './pages/Logout.js';
import { Sidebar } from './components/Sidebar.js';
import { ThemeToggle } from './components/ThemeToggle.js';
import { Menu as MenuIcon } from 'lucide-react';
import { IconButton } from '@mui/material';

/**
 * Shell + routing (docs/15 §3). The nav doubles as the claim-availability
 * map: sections whose admin claim is missing from the token are hidden
 * (the API would 403 anyway — this just avoids dead ends).
 *
 * MUI provider mounts INSIDE App (docs/16 §3): the 13 test files render
 * <App /> bare and keep doing so; main.tsx nests it for real startup.
 * The shell's sidebar is a MUI Drawer (docs/16 phase 6): permanent on
 * lg+ screens, temporary with backdrop on smaller viewports — replacing
 * daisyUI's checkbox-hack drawer. A small mobile-only hamburger row at
 * the top of the main area opens the temporary variant (the Topbar it
 * used to live in was removed; breadcrumb + identity moved to the
 * sidebar, which already owned sign-out).
 */
export function App() {
  const { token, sub, claims, logout } = useAuth();

  return (
    <ConsoleThemeProvider>
      {token ? <Console sub={sub ?? ''} claims={claims} logout={logout} /> : <LoginPage />}
    </ConsoleThemeProvider>
  );
}

function Console({ sub, claims, logout }: { sub: string; claims: string[]; logout: () => void }) {
  const [navOpen, setNavOpen] = useState(false);

  // Same prefix-covers semantics as the API's hasClaim() (claims.ts): a
  // granted SHORTER claim covers a longer one ('idp.admin' ⇒ every
  // idp.admin.* route). The old startsWith() check inverted this — it hid
  // Users/Sessions/Catalog for admins holding the broad 'idp.admin' grant.
  const has = (required: string) =>
    claims.some((granted) => {
      const parts = required.split('.');
      for (let depth = parts.length; depth >= 1; depth--) {
        if (granted === parts.slice(0, depth).join('.')) return true;
      }
      return false;
    });

  const sidebar = (
    /* w-full instead of w-64: the drawer paper owns the 256px width, so a
       fixed inner width + p-4 overflows the paper by the padding (the
       horizontal scrollbar). h-full + the overflow below keep the sidebar
       itself scrollable when the nav outgrows the viewport. */
    <div className="sidebar flex h-full w-full flex-col gap-4 overflow-y-auto p-4">
      <div className="flex items-center gap-2.5 px-2 pt-1">
        <ShieldCheck className="h-6 w-6 text-primary" aria-hidden />
        <h1 className="text-lg font-bold">IdP Admin</h1>
      </div>
      <Sidebar has={has} />
      <div className="mt-auto flex items-center justify-between gap-2 pl-2">
        <p className="hint break-all">{sub}</p>
        <ThemeToggle />
      </div>
      <Button variant="outlined" size="small" onClick={logout}>
        Sign out
      </Button>
    </div>
  );

  return (
    /* The shell is exactly one viewport tall (100dvh, not min-height):
        the document never scrolls; each pane — sidebar, main — scrolls
        inside itself. Tall pages (Security) used to push the whole page
        past the screen and scroll the sidebar along with it. */
    <Box sx={{ display: 'flex', height: '100dvh', overflow: 'hidden' }}>
      {/* Permanent sidebar on lg+ (hidden on smaller viewports). */}
      <MuiDrawer
        variant="permanent"
        sx={{
          width: 256,
          flexShrink: 0,
          display: { xs: 'none', lg: 'block' },
          '& .MuiDrawer-paper': {
            width: 256,
            boxSizing: 'border-box',
            position: 'relative',
            height: '100%',
            overflow: 'hidden',
          },
        }}
      >
        {sidebar}
      </MuiDrawer>
      {/* Temporary sidebar below lg, opened from the mobile hamburger row. */}
      <MuiDrawer
        variant="temporary"
        open={navOpen}
        onClose={() => setNavOpen(false)}
        ModalProps={{ keepMounted: true }}
        sx={{ display: { xs: 'block', lg: 'none' }, '& .MuiDrawer-paper': { width: 256, boxSizing: 'border-box' } }}
      >
        {sidebar}
      </MuiDrawer>
      <Box
        component="main"
        className="page flex-1 min-w-0"
        sx={{
          p: { xs: 2, lg: 3 },
          pt: { xs: 2, lg: 2 },
          height: '100dvh',
          overflowY: 'auto',
        }}
      >
        {/* Mobile-only hamburger (sidebar is permanent on lg+). */}
        <Box sx={{ display: { xs: 'flex', lg: 'none' }, alignItems: 'center', mb: 1 }}>
          <IconButton aria-label="open navigation" onClick={() => setNavOpen(true)} size="small">
            <MenuIcon className="h-4 w-4" aria-hidden />
          </IconButton>
        </Box>
        <Routes>
          <Route path="/" element={<DashboardPage has={has} />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/ad-groups" element={<AdGroupsPage />} />
          <Route path="/clients" element={<ClientsPage />} />
          <Route path="/scopes" element={<ScopesPage />} />
          <Route path="/roles" element={<RolesPage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/catalog" element={<CatalogPage />} />
          <Route path="/security" element={<SecurityPage />} />
          <Route path="/tokens" element={<TokensPage />} />
          <Route path="/logout" element={<LogoutPage />} />
          {/* Unknown routes land on the dashboard, not a user table. */}
          <Route path="*" element={<DashboardPage has={has} />} />
        </Routes>
      </Box>
    </Box>
  );
}
