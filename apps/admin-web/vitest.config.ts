import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Component tests for the admin console. The app code is ESM-only
// (`.js` import specifiers) — vitest handles that natively; jsdom gives
// the DOM testing-library needs.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
