import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs';

/**
 * The demo e2e imports the COMPILED IdP (../../dist) and the compiled demo
 * (../src built to dist). All #common/* specifiers inside the IdP are
 * resolved by Node's package.json "imports" field — one module graph, no
 * vite aliasing (the src/dist split trap from docs/10 gotcha #4).
 * Keep `npm run build` (root) fresh before running this suite.
 *
 * The IdP's ConfigModule reads env from process.cwd()/.env — from this
 * directory that misses the repo root .env, so preload it here.
 */
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (fs.existsSync(rootEnv)) {
  for (const line of fs.readFileSync(rootEnv, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// The IdP resolves OIDC_JWKS_PATH and DATABASE_URL against the process cwd.
// This suite runs from the demo package, so force absolute paths into the
// repo root — no chdir (vitest would then pick up the ROOT test suite).
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
process.env.OIDC_JWKS_PATH = `${repoRoot}/jwks.json`;
if (process.env.DATABASE_URL?.startsWith('file:./')) {
  process.env.DATABASE_URL = `file:${repoRoot}/${process.env.DATABASE_URL.slice('file:./'.length)}`;
}

export default defineConfig({
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.e2e-spec.ts'],
    environment: 'node',
  },
});
