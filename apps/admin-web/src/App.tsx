import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { Box, Button, Drawer as MuiDrawer, Toolbar } from '@mui/material';
import { useAuth } from './auth/AuthContext.js';
import { ConsoleThemeProvider } from './theme.js';
import { LoginPage } from './pages/Login.js';
import { DashboardPage } from './pages/Dashboard.js';
import { UsersPage } from './pages/Users.js';
import { ClientsPage } from './pages/Clients.js';
import { ScopesPage } from './pages/Scopes.js';
import { BundlesPage } from './pages/Bundles.js';
import { SessionsPage } from './pages/Sessions.js';
import { CatalogPage } from './pages/catalog/Catalog.js';
import { SecurityPage } from './pages/Security.js';
import { TokensPage } from './pages/Tokens.js';
import { Sidebar } from './components/Sidebar.js';
import { Topbar } from './components/Topbar.js';

/**
 * Shell + routing (docs/15 §3). The nav doubles as the claim-availability
 * map: sections whose admin claim is missing from the token are hidden
 * (the API would 403 anyway — this just avoids dead ends).
 *
 * MUI provider mounts INSIDE App (docs/16 §3): the 13 test files render
 * <App /> bare and keep doing so; main.tsx nests it for real startup.
 * The shell's sidebar is a MUI Drawer (docs/16 phase 6): permanent on
 * lg+ screens, temporary with backdrop on smaller viewports — replacing
 * daisyUI's checkbox-hack drawer. The Topbar's leading hamburger toggles
 * the temporary variant.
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
    <div className="sidebar flex min-h-full w-64 flex-col gap-4 p-4">
      <div className="flex items-center gap-2.5 px-2 pt-1">
        <ShieldCheck className="h-6 w-6 text-primary" aria-hidden />
        <h1 className="text-lg font-bold">IdP Admin</h1>
      </div>
      <Sidebar has={has} />
      <div className="mt-auto flex flex-col gap-2">
        <p className="hint break-all px-2">{sub}</p>
        <Button variant="outlined" size="small" onClick={logout}>
          Sign out
        </Button>
      </div>
    </div>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100dvh' }}>
      {/* Permanent sidebar on lg+ (hidden on smaller viewports). */}
      <MuiDrawer
        variant="permanent"
        sx={{
          width: 256,
          flexShrink: 0,
          display: { xs: 'none', lg: 'block' },
          '& .MuiDrawer-paper': { width: 256, boxSizing: 'border-box', position: 'relative' },
        }}
      >
        <Toolbar />
        {sidebar}
      </MuiDrawer>
      {/* Temporary sidebar below lg, toggled from the Topbar. */}
      <MuiDrawer
        variant="temporary"
        open={navOpen}
        onClose={() => setNavOpen(false)}
        ModalProps={{ keepMounted: true }}
        sx={{ display: { xs: 'block', lg: 'none' }, '& .MuiDrawer-paper': { width: 256, boxSizing: 'border-box' } }}
      >
        {sidebar}
      </MuiDrawer>
      <Box component="main" className="page flex-1 min-w-0" sx={{ p: { xs: 2, lg: 3 }, pt: 0 }}>
        {/* Sticky page-context bar: breadcrumb, dark-mode toggle, admin menu. */}
        <Topbar sub={sub} onLogout={logout} onNavToggle={() => setNavOpen(true)} />
        <Routes>
          <Route path="/" element={<DashboardPage has={has} />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/clients" element={<ClientsPage />} />
          <Route path="/scopes" element={<ScopesPage />} />
          <Route path="/bundles" element={<BundlesPage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/catalog" element={<CatalogPage />} />
          <Route path="/security" element={<SecurityPage />} />
          <Route path="/tokens" element={<TokensPage />} />
          {/* Unknown routes land on the dashboard, not a user table. */}
          <Route path="*" element={<DashboardPage has={has} />} />
        </Routes>
      </Box>
    </Box>
  );
}
