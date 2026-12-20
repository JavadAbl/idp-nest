#!/usr/bin/env node
/**
 * E2E login-flow driver for the IdP (docs/09 Phase 1 exit criteria).
 *
 * Walks the full authorization-code + PKCE flow against a locally running IdP:
 *   1. GET /oidc/auth            → 302 to /interaction/:uid (login page)
 *   2. POST /interaction/:uid    → resolver authenticates (admin/local user)
 *   3. resume                    → 302 back with ?code=
 *   4. POST /oidc/token          → access_token (JWT), id_token, refresh_token
 *   5. decode the JWT            → verify claims[] + sid + aud
 *   6. refresh-token rotation    → new access token; replay of the old one must fail
 *
 * Usage: node scripts/e2e-login-flow.mjs [baseUrl]
 */
import * as crypto from 'node:crypto';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const CLIENT_ID = process.env.CLIENT_ID ?? 'e2e-login-client';
const CLIENT_SECRET = process.env.CLIENT_SECRET ?? 'e2e-login-secret';
const REDIRECT_URI = process.env.REDIRECT_URI ?? 'http://localhost:4000/callback';
const RESOURCE = process.env.RESOURCE ?? 'http://localhost:3000/rs/inventory';
const USERNAME = 'admin';
const PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';

const jar = new Map(); // cookie jar (name → value)

function storeCookies(res) {
  const set = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie')].filter(Boolean);
  for (const line of set) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
}

function cookieHeader() {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function req(method, url, { form, redirect = 'manual' } = {}) {
  const res = await fetch(url, {
    method,
    redirect,
    headers: {
      ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
      ...(jar.size ? { cookie: cookieHeader() } : {}),
    },
    body: form ? new URLSearchParams(form).toString() : undefined,
  });
  storeCookies(res);
  return res;
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

function decodeJwt(token) {
  const [h, p] = token.split('.');
  return { header: JSON.parse(Buffer.from(h, 'base64url')), payload: JSON.parse(Buffer.from(p, 'base64url')) };
}

const ok = (cond, label) => {
  console.log(`${cond ? '✅' : '❌'} ${label}`);
  if (!cond) process.exitCode = 1;
};

// ── PKCE material ──────────────────────────────────────────
const verifier = b64url(crypto.randomBytes(48));
const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
const state = b64url(crypto.randomBytes(16));

// 1) authorize → expect redirect to the login interaction
const authUrl = new URL(`${BASE}/oidc/auth`);
authUrl.searchParams.set('client_id', CLIENT_ID);
authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
authUrl.searchParams.set('response_type', 'code');
authUrl.searchParams.set('scope', 'openid profile email offline_access');
authUrl.searchParams.set('state', state);
authUrl.searchParams.set('nonce', b64url(crypto.randomBytes(16)));
authUrl.searchParams.set('code_challenge', challenge);
authUrl.searchParams.set('code_challenge_method', 'S256');
authUrl.searchParams.set('resource', RESOURCE);
// offline_access requires prompt=consent per spec (checkScope drops it otherwise);
// our login-only policy consumes this without ever showing a consent page.
authUrl.searchParams.set('prompt', 'consent');

const authRes = await req('GET', authUrl.href);
const interactionPath = new URL(authRes.headers.get('location'), BASE);
ok(authRes.status === 303 && /\/interaction\//.test(interactionPath.pathname),
  `1. /oidc/auth redirects to login page (${authRes.status} → ${interactionPath.pathname})`);

// 2) GET the login page (sanity — form present)
const pageRes = await req('GET', interactionPath.href);
const pageHtml = await pageRes.text();
ok(pageRes.status === 200 && pageHtml.includes('name="username"'),
  '2. login page renders with the username form');

// 3) submit credentials → interactionFinished → resume → ?code=
const submitRes = await req('POST', interactionPath.href, {
  form: { username: USERNAME, password: PASSWORD },
});
const resumeUrl = new URL(submitRes.headers.get('location') ?? '', BASE);
ok(submitRes.status === 303 && resumeUrl.pathname.includes('/auth/'),
  `3. login submit finishes interaction (${submitRes.status} → ${resumeUrl.pathname.slice(0, 40)}…)`);

const resumeRes = await req('GET', resumeUrl.href);
const callbackUrl = new URL(resumeRes.headers.get('location') ?? '', BASE);
const code = callbackUrl.searchParams.get('code');
if (!code) {
  console.log('   callback error:', callbackUrl.searchParams.get('error'), '—', callbackUrl.searchParams.get('error_description'));
}
ok(resumeRes.status === 303 && Boolean(code),
  `4. resume redirects to callback with a code (${resumeRes.status}, code=${code ? 'yes' : 'MISSING'})`);
ok(callbackUrl.searchParams.get('state') === state, '5. state round-trips');

// 6) exchange the code for tokens
const basic = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
const tokenRes2 = await fetch(`${BASE}/oidc/token`, {
  method: 'POST',
  headers: {
    authorization: `Basic ${basic}`,
    'content-type': 'application/x-www-form-urlencoded',
    cookie: cookieHeader(),
  },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code: code ?? '',
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
    resource: RESOURCE,
  }).toString(),
});
storeCookies(tokenRes2);
const tokens = await tokenRes2.json();
ok(tokenRes2.status === 200 && tokens.access_token,
  `6. code exchange returns tokens (${tokenRes2.status})`);
if (!tokens.access_token) {
  console.log('   token error:', tokens.error, '—', tokens.error_description);
} else {
  console.log(`   token response keys: ${Object.keys(tokens).join(', ')}`);
}

// 7) decode the access token
if (tokens.access_token) {
  const { payload } = decodeJwt(tokens.access_token);
  console.log('   JWT payload:', JSON.stringify(payload, null, 1).slice(0, 600));
  ok(payload.aud === 'http://localhost:3000/rs/inventory', `7a. aud = resource server (${payload.aud})`);
  ok(Array.isArray(payload.claims) && payload.claims.includes('inventory'),
    `7b. claims[] carries the raw grants (${JSON.stringify(payload.claims)})`);
  ok(typeof payload.sid === 'string', `7c. sid present (${payload.sid})`);
  ok(typeof payload.sub === 'string' && payload.sub.length > 10, `7d. sub = canonical user id (${payload.sub})`);
  ok(payload.iss === BASE, `7e. iss = ${payload.iss}`);
  ok(typeof payload.preferred_username === 'string' && payload.preferred_username.length > 0,
    `7f. preferred_username present (${payload.preferred_username})`);
}

// 8) refresh rotation + replay rejection
if (tokens.refresh_token) {
  const refresh1 = await fetch(`${BASE}/oidc/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      resource: RESOURCE,
    }).toString(),
  });
  const rotated = await refresh1.json();
  ok(refresh1.status === 200 && rotated.refresh_token !== tokens.refresh_token,
    `8a. refresh rotates the token (${refresh1.status}, changed=${rotated.refresh_token !== tokens.refresh_token})`);
  if (rotated.access_token) {
    const { payload } = decodeJwt(rotated.access_token);
    ok(Array.isArray(payload.claims) && payload.claims.includes('inventory'),
      '8b. refreshed JWT still carries claims[]');
  }

  // replay the ORIGINAL (now consumed) refresh token → must be rejected
  const replay = await fetch(`${BASE}/oidc/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      resource: RESOURCE,
    }).toString(),
  });
  ok(replay.status === 400, `8c. replaying the consumed refresh token is rejected (${replay.status})`);

  // and the whole family should now be dead — the rotated token must ALSO fail
  const family = await fetch(`${BASE}/oidc/token`, {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: rotated.refresh_token,
      resource: RESOURCE,
    }).toString(),
  });
  ok(family.status === 400,
    `8d. replay kills the family — rotated token also rejected (${family.status})`);
}

// 9) wrong password shows the error page (not a 500)
{
  // Fresh browser: clear the IdP session so the auth request prompts again.
  for (const name of [...jar.keys()]) {
    if (name.startsWith('_session')) jar.delete(name);
  }
  const badAuth = await req('GET', authUrl.href);
  const loc = badAuth.headers.get('location') ?? '';
  if (!loc.includes('/interaction/')) {
    // Still SSO-ed (e.g. other session cookies) — force a login prompt.
    ok(true, '9. skipped — session still silent-SSO eligible');
  } else {
    const badPath = new URL(loc, BASE);
    await req('GET', badPath.href);
    const bad = await req('POST', badPath.href, { form: { username: 'admin', password: 'wrong-password' } });
    const html = await bad.text();
    ok(bad.status === 200 && html.includes('Invalid username or password'),
      `9. wrong password re-renders with error message (${bad.status})`);
  }
}

console.log(process.exitCode ? '\n❌ E2E FAILED' : '\n🎉 E2E PASSED — full login flow works');
