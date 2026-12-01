import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// Unmount between tests (RTL default with globals; explicit here since
// our vitest config sets globals: true but auto-cleanup needs this hook
// when not using the React automatic runtime side-effect).
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks(); // module-level api mocks keep call history otherwise
});
