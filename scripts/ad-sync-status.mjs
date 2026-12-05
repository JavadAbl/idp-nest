#!/usr/bin/env node
/** Print the directory-sync run history (dev convenience). */
const IDP = process.env.IDP ?? 'http://localhost:3000';

const tokenRes = await fetch(`${IDP}/api/auth/dev-admin-token`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    username: process.env.IDP_ADMIN_USERNAME ?? 'admin',
    password: process.env.IDP_ADMIN_PASSWORD ?? 'admin',
  }),
});
if (!tokenRes.ok) {
  console.error('admin login failed:', tokenRes.status);
  process.exit(1);
}
const { token } = await tokenRes.json();

const statusRes = await fetch(`${IDP}/api/ad/sync/status`, {
  headers: { authorization: `Bearer ${token}` },
});
const status = await statusRes.json();

console.log(`running=${status.running}  adUsers=${status.adUsers}\n`);
for (const r of status.runs) {
  console.log(
    `${new Date(r.startedAt).toISOString()}  ${r.trigger.padEnd(9)} ${r.status.padEnd(8)}` +
      ` created=${r.created} updated=${r.updated} disabled=${r.disabled} reenabled=${r.reenabled}` +
      ` rebound=${r.rebound} skipped=${r.skipped}` +
      (r.error ? `  error=${r.error}` : ''),
  );
}
