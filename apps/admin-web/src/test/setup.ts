import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// jsdom ships no window.matchMedia; MUI's useMediaQuery (and the theme
// provider's system-mode listener) calls it unguarded (docs/16 §3.5).
// Standard MUI testing recipe, stubbed once here for every test file.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

// Unmount between tests (RTL default with globals; explicit here since
// our vitest config sets globals: true but auto-cleanup needs this hook
// when not using the React automatic runtime side-effect).
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks(); // module-level api mocks keep call history otherwise
});
