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
    // The demo suite runs from its own package (apps/inventory-demo/vitest.config.ts
    // — its relative dist imports and env bootstrapping depend on that root);
    // grabbing it from here only produces false 'module not found' failures.
    exclude: ['**/node_modules/**', 'apps/inventory-demo/**'],
    fileParallelism: false, // suites share dev.db and real ports — run sequentially
  },
});
