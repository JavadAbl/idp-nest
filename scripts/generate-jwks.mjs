#!/usr/bin/env node
/**
 * Generates the IdP signing keyset (ES256) for local development.
 * Production keys must be provisioned via secret management — never generated
 * in the repo (docs/08: key compromise).
 *
 * Usage: node scripts/generate-jwks.mjs [output-path]
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

const out = process.argv[2] ?? 'jwks.json';

const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });

// Private JWK (with d) — the provider keystore signs with it and serves only
// the public parts at /oidc/.well-known/jwks.json.
const key = {
  ...privateKey.export({ format: 'jwk' }),
  use: 'sig',
  alg: 'ES256',
  kid: crypto.randomUUID(),
};

fs.writeFileSync(path.resolve(out), JSON.stringify({ keys: [key] }, null, 2) + '\n');
console.log(`✅ JWKS written to ${out} (kid: ${key.kid}, ES256)`);
console.log('   Add the path to OIDC_JWKS_PATH in .env. Keep this file secret in production.');
