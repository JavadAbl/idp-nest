import { NavLink, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext.js';
import { LoginPage } from './pages/Login.js';
import { UsersPage } from './pages/Users.js';
import { ClientsPage } from './pages/Clients.js';
import { ScopesPage } from './pages/Scopes.js';
import { BundlesPage } from './pages/Bundles.js';
import { SessionsPage } from './pages/Sessions.js';
import { CatalogPage } from './pages/catalog/Catalog.js';
import { SecurityPage } from './pages/Security.js';
import { TokensPage } from './pages/Tokens.js';

/**
 * Shell + routing. The nav doubles as the claim-availability map: sections
 * whose admin claim is missing from the token are hidden (the API would
 * 403 anyway — this just avoids dead ends).
 */
export function App() {
  const { token, sub, claims, logout } = useAuth();

  if (!token) {
    return <LoginPage />;
  }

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

  const nav = (to: string, label: string) => (
    <li>
      <NavLink to={to} className={({ isActive }) => (isActive ? 'menu-active' : '')}>
        {label}
      </NavLink>
    </li>
  );

  return (
    <div className="drawer lg:drawer-open">
      <input id="app-drawer" type="checkbox" className="drawer-toggle" />
      <div className="drawer-content flex flex-col">
        {/* Mobile top bar — the sidebar is a drawer below lg. */}
        <div className="navbar bg-base-200 lg:hidden">
          <div className="flex-none">
            <label htmlFor="app-drawer" className="btn btn-square btn-ghost" aria-label="open menu">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
            </label>
          </div>
          <span className="px-2 font-semibold">IdP Admin</span>
        </div>
        <main className="flex-1 p-4 lg:p-6 min-w-0">
          <Routes>
            <Route path="/users" element={<UsersPage />} />
            <Route path="/clients" element={<ClientsPage />} />
            <Route path="/scopes" element={<ScopesPage />} />
            <Route path="/bundles" element={<BundlesPage />} />
            <Route path="/sessions" element={<SessionsPage />} />
            <Route path="/catalog" element={<CatalogPage />} />
            <Route path="/security" element={<SecurityPage />} />
            <Route path="/tokens" element={<TokensPage />} />
            <Route path="*" element={<UsersPage />} />
          </Routes>
        </main>
      </div>
      <div className="drawer-side z-40">
        <label htmlFor="app-drawer" className="drawer-overlay" aria-label="close menu" />
        <aside className="bg-neutral text-neutral-content min-h-full w-64 flex flex-col gap-2 p-4">
          <h1 className="text-lg font-bold px-2">IdP Admin</h1>
          <p className="text-xs opacity-60 px-2 mb-2 break-all">{sub}</p>
          <nav className="menu menu-sm w-full gap-1 flex-1">
            {has('idp.admin.users') && nav('/users', 'Users')}
            {has('idp.admin.clients') && nav('/clients', 'Clients')}
            {has('idp.admin.clients') && nav('/scopes', 'Scopes')}
            {has('idp.admin.claims') && nav('/bundles', 'Bundles')}
            {has('idp.admin.sessions') && nav('/sessions', 'Sessions')}
            {has('idp.admin.claims') && nav('/catalog', 'Claim catalog')}
            {nav('/security', 'Security')}
            {nav('/tokens', 'Tokens')}
          </nav>
          <button className="btn btn-sm btn-outline opacity-90" onClick={logout}>
            Sign out
          </button>
        </aside>
      </div>
    </div>
  );
}
