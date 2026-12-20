/**
 * Live UserInfo smoke check against a running IdP: full code flow, then call
 * /oidc/me with the issued access token. Not part of the test suite.
 *
 *   node scripts/smoke-userinfo.mjs [username] [password]
 */
import { createHash, randomBytes } from 'node:crypto';

const IDP = process.env.IDP_URL ?? 'http://localhost:3000';
const CLIENT = process.env.OIDC_CLIENT_ID ?? 'admin-console';
const SECRET = process.env.OIDC_CLIENT_SECRET ?? 'admin-console-secret';
const REDIRECT = process.env.OIDC_REDIRECT_URI ?? 'http://localhost:5173/callback';
const RESOURCE = process.env.IDP_RESOURCE ?? 'http://localhost:3000/rs/admin';
const USER = process.argv[2] ?? 'admin';
const PASS = process.argv[3] ?? 'admin';

/** Minimal cookie jar — the interaction flow is cookie-bound. */
const jar = new Map();
const cookieHeader = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

async function step(url, init = {}) {
  const res = await fetch(url, {
    redirect: 'manual',
    ...init,
    headers: { ...(init.headers ?? {}), cookie: cookieHeader() },
  });
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const idx = pair.indexOf('=');
    jar.set(pair.slice(0, idx), pair.slice(idx + 1));
  }
  return res;
}

const verifier = randomBytes(48).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');

const authUrl = new URL('/oidc/auth', IDP);
Object.entries({
  client_id: CLIENT,
  response_type: 'code',
  scope: 'openid profile email',
  prompt: 'consent',
  redirect_uri: REDIRECT,
  resource: RESOURCE,
  code_challenge: challenge,
  code_challenge_method: 'S256',
  state: 'smoke',
  nonce: randomBytes(8).toString('hex'),
}).forEach(([k, v]) => authUrl.searchParams.set(k, v));

const auth = await step(authUrl);
console.log(`GET /oidc/auth -> ${auth.status} ${auth.headers.get('location') ?? ''}`);
const interaction = new URL(auth.headers.get('location'), IDP);

const form = await step(interaction);
console.log(`GET interaction -> ${form.status} ${form.headers.get('location') ?? ''}`);
const step2 = new URL(form.headers.get('location') ?? interaction, IDP);

const submit = await step(step2, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ username: USER, password: PASS }),
});
console.log(`POST interaction -> ${submit.status} ${submit.headers.get('location') ?? ''}`);
if (submit.status === 200) {
  const html = await submit.text();
  const m = /<p class="error">([^<]*)<\/p>/.exec(html);
  console.log(`form re-rendered: ${m ? m[1] : '(no error paragraph)'}`);
  process.exit(1);
}
const resume = new URL(submit.headers.get('location'), IDP);
const done = await step(resume);
console.log(`GET resume -> ${done.status} ${done.headers.get('location') ?? ''}`);
const callback = new URL(done.headers.get('location'), IDP);
const code = callback.searchParams.get('code');
if (!code) {
  console.error(`no code — landed at ${callback.href}`);
  process.exit(1);
}

const token = await fetch(new URL('/oidc/token', IDP), {
  method: 'POST',
  headers: {
    authorization: `Basic ${Buffer.from(`${CLIENT}:${SECRET}`).toString('base64')}`,
    'content-type': 'application/x-www-form-urlencoded',
  },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    resource: RESOURCE,
  }),
});
const tokens = await token.json();
if (!tokens.access_token) {
  console.error('token exchange failed:', tokens);
  process.exit(1);
}

const me = await fetch(new URL('/oidc/me', IDP), {
  headers: { authorization: `Bearer ${tokens.access_token}` },
});
console.log(`GET /oidc/me -> ${me.status}`);
console.log(JSON.stringify(await me.json(), null, 2));
