import { defineConfig } from 'vitest/config';

export default defineConfig({
  // vite 8.2 CJS-hoist bug: optimizing supertest (a CJS dep) rewrites its
  // default-import interop into a `const …= __vite__cjs…` statement that
  // lands BETWEEN the esbuild-hoisted import statements when the file also
  // contains decorators — Node rejects that as 'Invalid or unexpected
  // token'. Keeping supertest out of the optimizer preserves the plain
  // interop form that survives hoisting.
  resolve: {
    noExternal: [],
  },
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.spec.ts'],
    environment: 'node',
    server: {
      deps: {
        optimizeDeps: {
          exclude: ['supertest'],
        },
      },
    },
  },
});
