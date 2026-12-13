#!/usr/bin/env node
/** Verify effective grants for specific users via the admin API.
 *  Usage: node scripts/verify-grants.mjs <username>...
 *  Env: BASE (default http://localhost:3000), ADMIN_USER/ADMIN_PASSWORD
 *  (default the dev seed admin/admin). */
const BASE = process.env.BASE ?? 'http://localhost:3000';
const ADMIN_USER = process.env.ADMIN_USER ?? 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin';

async function main() {
  const login = await fetch(`${BASE}/api/auth/admin-token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASSWORD }),
  });
  if (!login.ok) throw new Error(`admin login failed: ${login.status}`);
  const { token } = await login.json();
  const auth = { authorization: `Bearer ${token}` };

  const list = await (await fetch(`${BASE}/api/users?pageSize=100`, { headers: auth })).json();
  const wanted = process.argv.slice(2);
  if (wanted.length === 0) throw new Error('pass at least one username');

  for (const name of wanted) {
    const u = (list.items ?? []).find((x) => x.username === name);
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
