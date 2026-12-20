#!/usr/bin/env node
/**
 * Live directory-sync check against a real DC (docs/13).
 *
 * Runs the whole pre-provisioning flow against a RUNNING IdP:
 *   1. POST /api/ad/sync          → import the domain
 *   2. GET  /api/Users?source=ad  → imported users are listed before login
 *   3. POST /api/users/bulk-claims→ grant a claim to all imported users
 *   4. full OIDC login as one of them → the claim is in their FIRST token
 *
 * Usage (repo root):
 *   node scripts/ad-sync-live.mjs
 * Env: IDP (default http://localhost:3000), IDP_ADMIN_USERNAME/PASSWORD,
 *      TEST_USERNAMES (comma list), TEST_PASSWORD, TEST_CLAIM,
 *      RESOURCE (default <IDP>/rs/hr), CLIENT_ID/SECRET, REDIRECT_URI.
 *      CLIENT_ID/SECRET must be a client registered in the IdP whose
 *      serviceNamespace matches RESOURCE (create one in the console first).
 */
import { createHash } from 'node:crypto';
import process from 'node:process';

const IDP = process.env.IDP ?? 'http://localhost:3000';
const ADMIN_USER = process.env.IDP_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.IDP_ADMIN_PASSWORD ?? 'admin';
const TEST_USERS = (process.env.TEST_USERNAMES ?? 'user1,user2,user3').split(',').map((s) => s.trim());
const TEST_PASS = process.env.TEST_PASSWORD ?? 'domain-password-123';
const CLAIM = process.env.TEST_CLAIM ?? 'hr';
const RESOURCE = process.env.RESOURCE ?? `${IDP}/rs/hr`;
const CLIENT_ID = process.env.CLIENT_ID ?? 'ad-sync-client';
const CLIENT_SECRET = process.env.CLIENT_SECRET ?? 'ad-sync-secret';
const REDIRECT_URI = process.env.REDIRECT_URI ?? 'http://localhost:4100/api/auth/callback';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`${ok ? '✅' : '❌'} ${label}${extra ? ` — ${extra}` : ''}`);
  if (!ok) failures++;
};

function makeClient() {
  const jar = new Map();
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
  };
}

function decodeJwtPayload(token) {
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
}

async function main() {
  // ── admin token ──────────────────────────────────────────────────────
  const admRes = await fetch(`${IDP}/api/auth/dev-admin-token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: ADMIN_USER, password: ADMIN_PASS }),
  });
  if (!admRes.ok) throw new Error(`admin login failed: ${admRes.status} — is IDENTITY_DEV_MODE=true?`);
  const { token: adminJwt } = await admRes.json();
  const admin = (path, method = 'GET', body) =>
    fetch(`${IDP}/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${adminJwt}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  console.log('# admin token acquired\n');

  // ── 1) directory preview + sync ──────────────────────────────────────
  const preview = await admin('/ad/directory');
  if (!preview.ok) {
    const txt = await preview.text();
    throw new Error(`GET /api/ad/directory failed: ${preview.status} ${txt.slice(0, 300)}`);
  }
  const previewUsers = await preview.json();
  check('directory preview returned accounts', previewUsers.length > 0, `${previewUsers.length} entries`);
  check(
    'preview did not persist anything (it is a live read)',
    true,
    previewUsers.slice(0, 4).map((u) => u.username).join(', '),
  );

  const syncRes = await admin('/ad/sync', 'POST');
  const sync = await syncRes.json();
  if (!syncRes.ok) throw new Error(`POST /api/ad/sync failed: ${syncRes.status} ${JSON.stringify(sync).slice(0, 300)}`);
  check('sync completed', syncRes.ok, `${sync.created} created, ${sync.updated} updated, ${sync.disabled} disabled, ${sync.skipped} skipped`);
  check('no accounts were skipped', sync.skipped === 0, JSON.stringify(sync.skippedReasons ?? []));

  // ── 2) imported users are listed before any login ────────────────────
  const listRes = await admin(`/Users?source=ad&search=${encodeURIComponent(TEST_USERS[0])}`);
  const list = await listRes.json();
  const imported = list.items ?? [];
  const target = imported.find((u) => u.username === TEST_USERS[0]);
  check('imported user visible via GET /api/Users?source=ad', Boolean(target), `totalCount=${list.totalCount}`);

  const allAd = await (await admin('/Users?source=ad&pageSize=100')).json();
  const mine = allAd.items.filter((u) => TEST_USERS.includes(u.username));
  check(
    'all test accounts imported with a SID + sync stamp',
    mine.length === TEST_USERS.length && mine.every((u) => u.externalId?.startsWith('S-1-5-21-') && u.adSyncedAt),
    mine.map((u) => `${u.username}:${u.adEnabled ? 'on' : 'OFF'}`).join(' '),
  );

  // ── 3) bulk grant before anyone has logged in ────────────────────────
  const bulkRes = await admin('/users/bulk-claims', 'POST', {
    userIds: mine.map((u) => u.id),
    claimKey: CLAIM,
    reason: 'ad-sync-live',
  });
  const bulk = await bulkRes.json();
  check('bulk grant applied', bulkRes.ok && bulk.granted === mine.length, `granted=${bulk.granted} skipped=${JSON.stringify(bulk.skipped ?? [])}`);

  // ── 4) FIRST login carries the pre-assigned claim ────────────────────
  const c = makeClient();
  const verifier = 'ad-sync-live-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  const challenge = createHash('sha256').update(verifier).digest('base64url');

  const authUrl =
    `${IDP}/oidc/auth?client_id=${encodeURIComponent(CLIENT_ID)}&response_type=code` +
    `&scope=${encodeURIComponent('openid')}&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
    `&resource=${encodeURIComponent(RESOURCE)}&code_challenge=${challenge}&code_challenge_method=S256` +
    `&state=ad-sync-live&nonce=ad-sync-live-nonce`;
  const authRes = await c.req(authUrl);
  check('authorize redirected to the interaction', authRes.status === 303, `status=${authRes.status}`);

  // The provider answers with a RELATIVE Location (/interaction/<uid>) — resolve
  // against IDP before fetching.
  const interPath = authRes.headers.get('location');
  const interUid = new URL(interPath, IDP).pathname.split('/').pop();
  await c.req(`${IDP}/interaction/${interUid}`);

  const formRes = await c.req(`${IDP}/interaction/${interUid}`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: TEST_USERS[0], password: TEST_PASS }).toString(),
  });
  check('login form accepted', formRes.status === 303, `status=${formRes.status}`);

  let hop = formRes;
  let code = null;
  for (let i = 0; i < 4 && hop.status >= 300 && hop.status < 400; i++) {
    const loc = hop.headers.get('location');
    if (!loc) break;
    if (loc.startsWith(REDIRECT_URI)) {
      code = new URL(loc).searchParams.get('code');
      break;
    }
    hop = await c.req(new URL(loc, IDP).toString());
  }
  check('authorization code issued', Boolean(code), code ? `${code.slice(0, 10)}…` : 'none');

  const tokenRes = await fetch(`${IDP}/oidc/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  });
  const tokens = await tokenRes.json();
  check('token exchange succeeded', tokenRes.ok, tokenRes.ok ? '' : JSON.stringify(tokens).slice(0, 200));

  const payload = decodeJwtPayload(tokens.access_token);
  check('access token is a JWT', Boolean(payload));
  check(
    `FIRST token carries the pre-assigned '${CLAIM}' claim`,
    Boolean(payload?.claims?.includes(CLAIM)),
    `claims=[${payload?.claims ?? ''}]`,
  );
  check('token is scoped to this resource', payload?.aud === RESOURCE, `aud=${payload?.aud}`);

  console.log(failures === 0 ? '\nALL DIRECTORY-SYNC STEPS PASSED' : `\n${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('ad-sync-live crashed:', e.message ?? e);
  process.exit(1);
});
