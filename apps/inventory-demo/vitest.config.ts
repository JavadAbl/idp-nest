import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';

/**
 * The demo e2e imports the COMPILED IdP (@idp/idp-api/dist) and the compiled
 * demo (../src built to dist). All #common/* specifiers inside the IdP are
 * resolved by the IdP package's own "imports" field — one module graph, no
 * vite aliasing (the src/dist split trap from docs/10 gotcha #4).
 * Keep the IdP and SDK builds fresh before running this suite
 * (`turbo run test` does that via dependsOn: ^build).
 *
 * The IdP's ConfigModule reads env from process.cwd()/.env — from this
 * directory that misses the IdP package's .env, so preload it here.
 */
const idpPackageRoot = fileURLToPath(new URL('../idp-api/', import.meta.url));
const idpEnv = `${idpPackageRoot}.env`;
if (fs.existsSync(idpEnv)) {
  for (const line of fs.readFileSync(idpEnv, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// The IdP resolves OIDC_JWKS_PATH and DATABASE_URL against the process cwd.
// This suite runs from the demo package, so force absolute paths into the
// IdP package — no chdir (vitest would then pick up the IdP test suite).
process.env.OIDC_JWKS_PATH = `${idpPackageRoot}jwks.json`;
if (process.env.DATABASE_URL?.startsWith('file:./')) {
  process.env.DATABASE_URL = `file:${idpPackageRoot}${process.env.DATABASE_URL.slice('file:./'.length)}`;
}

// Redis is required by the IdP; the factory below swaps the connection for
// ioredis-mock, so this only has to be a valid URL.
process.env.REDIS_URL ??= 'redis://localhost:6379';

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    environment: 'node'
  },
});
