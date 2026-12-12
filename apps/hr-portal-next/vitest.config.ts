import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Session-layer unit tests (token validation against a local discovery +
// JWKS fixture). next/headers is mocked (not importable outside a Next
// request scope); the one route handler under test (token-route.test.ts)
// imports via the @/ alias, which needs an explicit mapping here.
export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.test.ts'],
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
});
