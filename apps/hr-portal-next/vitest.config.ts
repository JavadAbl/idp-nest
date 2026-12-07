import { defineConfig } from 'vitest/config';

// Session-layer unit tests (token validation against a local discovery +
// JWKS fixture). No path aliases needed: the tests import relative
// modules and mock next/headers, which isn't importable outside a Next
// request scope.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
  },
});
