#!/usr/bin/env node
/** Verify effective grants for specific users via the admin API.
 *  Usage: node scripts/verify-grants.mjs <username>...  (defaults to the
 *  two bulk-grant test users). */
const BASE = 'http://localhost:5173';

async function main() {
  const login = await fetch(`${BASE}/api/auth/admin-token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin-password-123' }),
  });
  const { token } = await login.json();
  const auth = { authorization: `Bearer ${token}` };

  const list = await (await fetch(`${BASE}/api/users?pageSize=100`, { headers: auth })).json();
  const wanted = process.argv.slice(2).length
    ? process.argv.slice(2)
    : ['bundle-e2e-user-2', 'bundle-e2e-user'];

  for (const name of wanted) {
    const u = list.items.find((x) => x.username === name);
    if (!u) {
      console.log(`${name}: not found`);
      continue;
    }
    const eff = await (await fetch(`${BASE}/api/users/${u.id}/claims/effective`, { headers: auth })).json();
    console.log(
      `${name} →`,
      eff.grants.length ? eff.grants.map((g) => `${g.claimKey} [${g.provenance}]`).join(', ') : '(no grants)',
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
