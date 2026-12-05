import { NavLink, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext.js';
import { LoginPage } from './pages/Login.js';
import { OidcCallbackPage } from './pages/OidcCallback.js';
import { UsersPage } from './pages/Users.js';
import { SessionsPage } from './pages/Sessions.js';
import { CatalogPage } from './pages/catalog/Catalog.js';
import { PendingPage } from './pages/catalog/Pending.js';
import { SecurityPage } from './pages/Security.js';
import { ClientsPage } from './pages/Clients.js';

/**
 * Shell + routing. The nav doubles as the claim-availability map: sections
 * whose admin claim is missing from the token are hidden (the API would
 * 403 anyway — this just avoids dead ends).
 */
export function App() {
  const { token, sub, claims, logout } = useAuth();
  if (!token) return <LoginPage />;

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

  return (
    <div className="shell">
      <aside className="sidebar">
        <h1>IdP Admin</h1>
        <p className="who">{sub}</p>
        <nav>
          {has('idp.admin.users') && <NavLink to="/users">Users</NavLink>}
          {has('idp.admin.clients') && <NavLink to="/clients">Clients</NavLink>}
          {has('idp.admin.sessions') && <NavLink to="/sessions">Sessions</NavLink>}
          {has('idp.admin.claims') && <NavLink to="/catalog">Claim catalog</NavLink>}
          {has('idp.admin.claims') && <NavLink to="/catalog/pending">Pending approvals</NavLink>}
          <NavLink to="/security">Security</NavLink>
        </nav>
        <button onClick={logout}>Sign out</button>
      </aside>
      <main>
        <Routes>
          <Route path="/callback" element={<OidcCallbackPage />} />
          <Route path="/users" element={<UsersPage />} />
          <Route path="/clients" element={<ClientsPage />} />
          <Route path="/sessions" element={<SessionsPage />} />
          <Route path="/catalog" element={<CatalogPage />} />
          <Route path="/catalog/pending" element={<PendingPage />} />
          <Route path="/security" element={<SecurityPage />} />
          <Route path="*" element={<UsersPage />} />
        </Routes>
      </main>
    </div>
  );
}
