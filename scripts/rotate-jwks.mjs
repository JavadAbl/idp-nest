#!/usr/bin/env node
/**
 * JWKS rotation for the IdP signing keystore (docs/09 runbook, made
 * executable). Key rotation without downtime works by OVERLAP:
 *
 *   1. `node scripts/rotate-jwks.mjs add`
 *      → generates a NEW ES256 key, PREPENDS it (new tokens sign with it),
 *        keeps the old key in the set (old tokens still verify).
 *   2. Wait ≥ the longest token TTL (access tokens here: minutes; refresh
 *      tokens are rotated on use, so the old key only needs to outlive the
 *      ACCESS token TTL + clock skew).
 *   3. `node scripts/rotate-jwks.mjs prune`
 *      → drops every key except the newest (first in the set).
 *
 * `node scripts/rotate-jwks.mjs verify` inspects the set without changes.
 * Safety rails: refuses to prune down to zero keys, refuses `add` when the
 * set already holds an overlap (you probably forgot to prune).
 */
import * as fs from 'node:fs';
import * as crypto from 'node:crypto';

const KEYS_PATH = process.env.OIDC_JWKS_PATH ?? 'jwks.json';

function load() {
  const jwks = JSON.parse(fs.readFileSync(KEYS_PATH, 'utf-8'));
  if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
    console.error(`✖ ${KEYS_PATH} has no keys — refusing to touch it.`);
    process.exit(1);
  }
  return jwks;
}

function save(jwks) {
  fs.writeFileSync(`${KEYS_PATH}.bak`, fs.readFileSync(KEYS_PATH)); // rollback copy
  fs.writeFileSync(KEYS_PATH, JSON.stringify(jwks, null, 2) + '\n');
}

function newSigningKey() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = privateKey.export({ format: 'jwk' });
  return { ...jwk, use: 'sig', alg: 'ES256', kid: crypto.randomUUID() };
}

const [cmd] = process.argv.slice(2);

if (cmd === 'add') {
  const jwks = load();
  const signing = jwks.keys.filter((k) => k.use === 'sig');
  if (signing.length >= 2) {
    console.error(`✖ an overlap is already in effect (${signing.length} signing keys) — run 'prune' first.`);
    process.exit(1);
  }
  const key = newSigningKey();
  // Prepend: the provider signs with the FIRST matching key; the old key
  // stays for verification until pruned.
  jwks.keys = [key, ...jwks.keys];
  save(jwks);
  console.log(`✔ added ${key.kid} (now signing). Old keys kept for verification.`);
  console.log(`  backup: ${KEYS_PATH}.bak`);
  console.log(`  next: wait ≥ access-token TTL, then 'node scripts/rotate-jwks.mjs prune'.`);
} else if (cmd === 'prune') {
  const jwks = load();
  const signing = jwks.keys.filter((k) => k.use === 'sig');
  if (signing.length < 2) {
    console.error(`✖ nothing to prune (${signing.length} signing key(s)).`);
    process.exit(1);
  }
  const [newest, ...old] = signing;
  const oldKids = old.map((k) => k.kid ?? '?');
  jwks.keys = [newest, ...jwks.keys.filter((k) => k.use !== 'sig')];
  save(jwks);
  console.log(`✔ pruned ${oldKids.join(', ')} — ${newest.kid} is the only signing key.`);
  console.log(`  backup: ${KEYS_PATH}.bak`);
} else if (cmd === 'verify') {
  const jwks = load();
  const signing = jwks.keys.filter((k) => k.use === 'sig');
  console.log(`${KEYS_PATH}: ${jwks.keys.length} key(s), ${signing.length} signing`);
  for (const k of signing) {
    const hasPrivate = Boolean(k.d);
    console.log(`  ${k.kid} alg=${k.alg} ${hasPrivate ? 'private+public (signing material)' : 'public only'}`);
  }
  if (signing.length > 1) {
    console.log('  ⚠ overlap in effect — remember to prune after the token TTL window.');
  }
} else {
  console.log('usage: node scripts/rotate-jwks.mjs <add|prune|verify>');
  process.exit(cmd ? 1 : 0);
}
