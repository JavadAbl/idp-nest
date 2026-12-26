#!/usr/bin/env node
/**
 * JWKS rotation for the IdP signing keystore (docs/11 runbook, made
 * executable). The keyset lives in the OIDC_JWKS environment variable, not on
 * disk; the script reads the CURRENT keyset from the environment and prints
 * the UPDATED single-line JSON so you can put it back into your secret store
 * (or .env). Rotation without downtime works by OVERLAP:
 *
 *   1. `node --env-file=.env scripts/rotate-jwks.mjs add`
 *      → generates a NEW ES256 key, PREPENDS it (new tokens sign with it),
 *        keeps the old key in the set (old tokens still verify).
 *   2. Update OIDC_JWKS in the deployment environment and restart every replica.
 *   3. Wait ≥ the access-token TTL (+ clock skew).
 *   4. `node --env-file=.env scripts/rotate-jwks.mjs prune`
 *      → drops every key except the newest (first in the set), update the
 *        environment and restart again.
 *
 * `verify` inspects the current set without changes. `--env` wraps the updated
 * JSON as a ready-to-paste `OIDC_JWKS='...'` .env line.
 * Safety rails: refuses to prune down to zero keys, refuses `add` when the
 * set already holds an overlap (you probably forgot to prune).
 */
import * as crypto from 'node:crypto';

const raw = process.env.OIDC_JWKS;
const envLine = process.argv.includes('--env');
const [cmd] = process.argv.slice(2).filter((a) => !a.startsWith('--'));

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

function load() {
  if (!raw) {
    fail('OIDC_JWKS is not set — run with `node --env-file=.env scripts/rotate-jwks.mjs <cmd>` or export OIDC_JWKS');
  }
  let jwks;
  try {
    jwks = JSON.parse(raw);
  } catch (err) {
    fail(`OIDC_JWKS is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
    fail('OIDC_JWKS has no keys — refusing to touch it.');
  }
  return jwks;
}

function printUpdated(jwks) {
  const json = JSON.stringify(jwks);
  process.stdout.write(envLine ? `OIDC_JWKS='${json}'\n` : `${json}\n`);
}

function newSigningKey() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { ...jwk, use: 'sig', alg: 'ES256', kid: crypto.randomUUID() };
}

if (cmd === 'add') {
  const jwks = load();
  const signing = jwks.keys.filter((k) => k.use === 'sig');
  if (signing.length >= 2) {
    fail(`an overlap is already in effect (${signing.length} signing keys) — run 'prune' first.`);
  }
  const key = newSigningKey();
  // Prepend: the provider signs with the FIRST matching key; the old key
  // stays for verification until pruned.
  jwks.keys = [key, ...jwks.keys];
  printUpdated(jwks);
  console.error(`✔ added ${key.kid} (now signing). Old keys kept for verification.`);
  console.error('  put the new OIDC_JWKS into the deployment environment and restart every IdP replica.');
  console.error("  next: wait ≥ access-token TTL, then run 'prune'.");
} else if (cmd === 'prune') {
  const jwks = load();
  const signing = jwks.keys.filter((k) => k.use === 'sig');
  if (signing.length < 2) {
    fail(`nothing to prune (${signing.length} signing key(s)).`);
  }
  const [newest, ...old] = signing;
  const oldKids = old.map((k) => k.kid ?? '?');
  jwks.keys = [newest, ...jwks.keys.filter((k) => k.use !== 'sig')];
  printUpdated(jwks);
  console.error(`✔ pruned ${oldKids.join(', ')} — ${newest.kid} is the only signing key.`);
  console.error('  put the new OIDC_JWKS into the deployment environment and restart every IdP replica.');
} else if (cmd === 'verify') {
  const jwks = load();
  const signing = jwks.keys.filter((k) => k.use === 'sig');
  console.log(`OIDC_JWKS: ${jwks.keys.length} key(s), ${signing.length} signing`);
  for (const k of signing) {
    const hasPrivate = Boolean(k.d);
    console.log(`  ${k.kid} alg=${k.alg} ${hasPrivate ? 'private+public (signing material)' : 'public only'}`);
  }
  if (signing.length > 1) {
    console.log('  ⚠ overlap in effect — remember to prune after the token TTL window.');
  }
} else {
  console.log('usage: node --env-file=.env scripts/rotate-jwks.mjs <add|prune|verify> [--env]');
  process.exit(cmd ? 1 : 0);
}
