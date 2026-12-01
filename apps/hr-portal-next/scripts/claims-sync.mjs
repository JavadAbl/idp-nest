#!/usr/bin/env node
/**
 * Claims-sync e2e for the hr-portal-next dummy client (apps/hr-portal-next).
 *
 * Proves, against a running IdP + portal:
 *   1. full OIDC login (PKCE + resource indicator) via the IdP's scripted
 *      login form → the portal session works;
 *   2. a claim granted on the IdP (admin API) shows up in the portal's
 *      claims[] after a token refresh — and the guarded route flips 403→200;
 *   3. revoking flips it back on the next refresh (200→403);
 *   4. the old access token does NOT carry the new claim (fresh AT only) —
 *      i.e. the sync point is refresh, not magic.
 *
 * Usage (from repo root): node apps/hr-portal-next/scripts/claims-sync.mjs
 *   Requires: IdP on :3000 (dev mode, seeded), portal on :4100.
 */
const IDP = process.env.IDP_ISSUER ?? 'http://localhost:3000';
const PORTAL = process.env.PORTAL_URL ?? 'http://localhost:4100';
const ADMIN_USER = process.env.IDP_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.IDP_ADMIN_PASSWORD ?? 'admin-password-123';
const TEST_USER = process.env.TEST_USERNAME ?? 'jdoe';
const TEST_PASS = process.env.TEST_PASSWORD ?? 'domain-password-123';
const CLAIM = 'hr.employees.list';

let failures = 0;
function check(label, ok, extra = '') {
  console.log(`${ok ? '✅' : '❌'} ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
}

/** Minimal cookie-jar fetch (the portal session + IdP interaction cookies). */
function makeClient() {
  const jar = new Map(); // name → value
  return {
    async req(url, opts = {}) {
      const cookie = [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
      const res = await fetch(url, {
        ...opts,
        redirect: 'manual',
        headers: { ...opts.headers, ...(cookie ? { cookie } : {}) },
      });
      for (const raw of res.headers.getSetCookie?.() ?? []) {
        const [pair] = raw.split(';');
        const eq = pair.indexOf('=');
        jar.set(pair.slice(0, eq), pair.slice(eq + 1));
      }
      return res;
    },
    cookie(name) {
      return jar.get(name);
    },
  };
}

async function main() {
  const c = makeClient();

  // ── admin JWT (dev bootstrap endpoint) ──────────────────────────────
  const admRes = await fetch(`${IDP}/api/auth/dev-admin-token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
  });
  if (!admRes.ok) throw new Error(`admin login failed: ${admRes.status}`);
  const { token: adminJwt } = await admRes.json();
  console.log(`# admin token acquired`);

  const admin = (path, method = 'GET', body) =>
    fetch(`${IDP}/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${adminJwt}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

  // find jdoe's id + make sure the claim is approved in the catalog
  const usersRes = await admin('/Users?search=jdoe');
  const users = await usersRes.json();
  const jdoe = users.items.find((u) => u.username === TEST_USER);
  if (!jdoe) throw new Error(`${TEST_USER} not found — run npm run db:seed`);
  await admin(`/claims/catalog/${CLAIM}/approve`, 'POST').catch(() => {}); // may already be approved
  // clean slate: revoke if present
  await admin(`/users/${jdoe.id}/claims/${CLAIM}`, 'DELETE').catch(() => {});
  console.log(`# test user: ${TEST_USER} (${jdoe.id}); claim under test: ${CLAIM}`);

  // ── 1. scripted OIDC login through the real endpoints ───────────────
  const loginRes = await c.req(`${PORTAL}/api/auth/login`);
  const authUrl = loginRes.headers.get('location');
  check('login route redirects to IdP /oidc/auth', Boolean(authUrl && authUrl.startsWith(`${IDP}/oidc/auth`)));

  // the IdP bounces to /interaction/:uid with a session cookie
  const interRes = await c.req(authUrl);
  const interUrl = interRes.headers.get('location') ?? authUrl;
  const uid = new URL(interUrl, IDP).pathname.split('/')[2];
  check('IdP interaction started', Boolean(uid), `uid=${uid}`);

  // POST the login form (same contract as the rendered page)
  const formRes = await c.req(`${IDP}/interaction/${encodeURIComponent(uid)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: TEST_USER, password: TEST_PASS }).toString(),
  });
  // interactionFinished → 302 back into /oidc/auth → 302 to the portal callback
  let hop = formRes;
  let callbackUrl = null;
  for (let i = 0; i < 4 && hop.status >= 300 && hop.status < 400; i++) {
    const loc = hop.headers.get('location');
    if (!loc) break;
    if (loc.startsWith(`${PORTAL}/api/auth/callback`)) {
      callbackUrl = loc;
      break;
    }
    hop = await c.req(new URL(loc, IDP).toString());
  }
  check('login form accepted, redirected to portal callback', Boolean(callbackUrl));

  const cbRes = await c.req(callbackUrl);
  // NextResponse.redirect → 307 (temporary) — the session cookie is what matters
  check('portal callback set the session cookie', [302, 307].includes(cbRes.status) && c.cookie('hr_portal_session') !== undefined);

  const me1 = await (await c.req(`${PORTAL}/api/auth/me`)).json();
  check('session identity is the test user', me1.username === TEST_USER || me1.sub === jdoe.id, `sub=${me1.sub?.slice(0, 8)}`);
  check('fresh session carries no test claim', !me1.claims?.includes(CLAIM), `claims=[${me1.claims}]`);

  // ── 2. guarded route denies without the claim ───────────────────────
  const noClaim = await c.req(`${PORTAL}/api/employees`);
  check('GET /api/employees → 403 without the claim', noClaim.status === 403);

  // ── 3. grant on the IdP → refresh → claim arrives ───────────────────
  const grantRes = await admin(`/users/${jdoe.id}/claims`, 'POST', { claimKey: CLAIM, reason: 'claims-sync e2e' });
  check(`admin granted ${CLAIM}`, [200, 201, 204].includes(grantRes.status), `status=${grantRes.status}`);

  const beforeRefresh = await (await c.req(`${PORTAL}/api/auth/me`)).json();
  check('old access token does NOT yet carry the claim', !beforeRefresh.claims.includes(CLAIM));

  const refreshRes = await c.req(`${PORTAL}/api/auth/refresh`, { method: 'POST' });
  check('token refresh succeeded', refreshRes.status === 200, `status=${refreshRes.status}`);
  const me2 = await refreshRes.json();
  check('new access token carries the granted claim', me2.claims.includes(CLAIM), `claims=[${me2.claims}]`);

  const withClaim = await c.req(`${PORTAL}/api/employees`);
  check('GET /api/employees → 200 with the claim', withClaim.status === 200);

  // ── 4. revoke on the IdP → refresh → claim gone ─────────────────────
  const revokeRes = await admin(`/users/${jdoe.id}/claims/${CLAIM}`, 'DELETE');
  check(`admin revoked ${CLAIM}`, [200, 204].includes(revokeRes.status), `status=${revokeRes.status}`);

  const refresh2 = await c.req(`${PORTAL}/api/auth/refresh`, { method: 'POST' });
  const me3 = await refresh2.json();
  check('claim removed from the token after refresh', refresh2.status === 200 && !me3.claims.includes(CLAIM), `claims=[${me3.claims}]`);

  const deniedAgain = await c.req(`${PORTAL}/api/employees`);
  check('GET /api/employees → 403 again after revoke', deniedAgain.status === 403);

  // ── summary ─────────────────────────────────────────────────────────
  console.log(failures === 0 ? '\nALL CLAIMS-SYNC CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('e2e crashed:', e);
  process.exit(1);
});
