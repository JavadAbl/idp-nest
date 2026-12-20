import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';
import { fileURLToPath } from 'node:url';

/**
 * Alias #common/* and #modules/* to the TS sources for tests. Without this,
 * Node's package.json "imports" field resolves them to ./dist/* (compiled JS),
 * producing two different module graphs (src via relative imports, dist via
 * aliases) and Nest DI token mismatches (abstract contract classes).
 */
export default defineConfig({
  plugins: [tsconfigPaths()],
  resolve: {
    alias: [
      {
        find: /^#common\/(.*)$/,
        replacement: fileURLToPath(new URL('./src/common/$1', import.meta.url)),
      },
      {
        find: /^#modules\/(.*)$/,
        replacement: fileURLToPath(new URL('./src/modules/$1', import.meta.url)),
      },
    ],
  },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // REDIS_URL default — the IdP requires it; the suites swap the
    // connection for ioredis-mock via the IAM_REDIS override.
    setupFiles: ['./test/setup-env.ts'],
    // Scoped to this package: the demo suite lives in its own workspace
    // package with its own config, so it is never collected from here.
    exclude: ['**/node_modules/**'],
    fileParallelism: false, // suites share the IdP database and real ports — run sequentially
  },
});
