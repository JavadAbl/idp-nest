#!/usr/bin/env node
/**
 * Generates the IdP signing keyset (ES256) for local development and writes it
 * into the .env file as the OIDC_JWKS variable (single-line JWKS JSON).
 * Production keys must be provisioned via secret management — never generated
 * in the repo (docs/08: key compromise).
 *
 * Usage:
 *   node scripts/generate-jwks.mjs [env-file]
 *
 * `env-file` defaults to `../.env` relative to this script (apps/idp-api/.env),
 * so the command works from any cwd. An existing OIDC_JWKS line is replaced;
 * otherwise one is appended.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const envPath = process.argv[2] ?? fileURLToPath(new URL('../.env', import.meta.url));

const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

// Private JWK (with d) — the provider keystore signs with it and serves only
// the public parts at /oidc/jwks.
const key = {
  ...privateKey.export({ format: 'jwk' }),
  use: 'sig',
  alg: 'ES256',
  kid: crypto.randomUUID(),
};

const json = JSON.stringify({ keys: [key] });
const line = `OIDC_JWKS='${json}'`;

const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf-8') : '';
const replaced = /^OIDC_JWKS=.*$/m.test(existing);
const next = replaced
  ? existing.replace(/^OIDC_JWKS=.*$/m, line)
  : `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}${line}\n`;

fs.writeFileSync(envPath, next);
console.log(`✅ OIDC_JWKS written to ${envPath} (kid: ${key.kid}, ES256, ${replaced ? 'replaced' : 'appended'})`);
console.log('   Keep this value secret in production (it contains the private key).');
