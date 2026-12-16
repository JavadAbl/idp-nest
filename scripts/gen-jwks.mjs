// Generate a dev jwks.json (ES256 keypair) for the IdP's OIDC signing keys.
// The script referenced by .env.example (scripts/generate-jwks.mjs) is not
// in the repo, so this reproduces the standard shape the factory expects:
// { keys: [{ kid, kty: 'EC', crv: 'P-256', x, y, d, alg: 'ES256', use: 'sig' }] }
import { generateKeyPairSync, createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pub = publicKey.export({ format: 'jwk' });
const priv = privateKey.export({ format: 'jwk' });
// oidc-provider keys need a kid (userinfo looks keys up by it); derive a
// stable thumbprint per RFC 7638 so it is content-addressed, not random.
const kid = createHash('sha256')
  .update(JSON.stringify({ crv: pub.crv, kty: pub.kty, x: pub.x, y: pub.y }))
  .digest('base64url');
const jwk = { ...pub, kid, d: priv.d, alg: 'ES256', use: 'sig' };
writeFileSync(process.argv[2] ?? 'jwks.json', JSON.stringify({ keys: [jwk] }, null, 2) + '\n');
console.log('wrote', process.argv[2] ?? 'jwks.json', 'kid', kid);
