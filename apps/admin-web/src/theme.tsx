import { type ReactNode } from 'react';
import {
  createTheme,
  ThemeProvider as MuiThemeProvider,
} from '@mui/material/styles';
import { CssBaseline } from '@mui/material';

/**
 * The console theme — MUI stock, by request: the default palette and
 * default component styling in both color schemes (the docs/16 §3
 * palette captured from daisyUI — indigo primary, pink secondary, the
 * #1d232a dark base — was dropped in favor of MUI's own blues, greys
 * and surfaces).
 *
 * cssVariables mode stays: it emits every palette slot as
 * `--mui-palette-*` custom properties, and styles.css's `@theme inline`
 * bridge maps the legacy semantic utilities (bg-base-100, text-primary,
 * …) onto those vars — so MUI components and Tailwind utilities alike
 * re-resolve to the defaults and keep switching with the scheme.
 * `colorSchemes: { light: true, dark: true }` opts into MUI's own
 * light and dark palettes rather than per-scheme overrides.
 *
 * The single surviving override is button textTransform — docs/16 G2:
 * MUI's default uppercase would visually rename every button while the
 * accessible names stay intact, the worst kind of change.
 */
export const consoleTheme = createTheme({
  cssVariables: { colorSchemeSelector: 'data' },
  colorSchemes: { light: true, dark: true },
  typography: {
    button: { textTransform: 'none' as const },
  },
});

/** Same provider in the app and every test: App.tsx mounts this so the
 *  13 test files keep rendering <App /> without their own provider. */
export function ConsoleThemeProvider({ children }: { children: ReactNode }) {
  // Apply the stored/admin/system color scheme before first paint of
  // MUI surfaces. Reuses daisyUI-era storage key 'idp-admin-theme'
  // so existing admins keep their preference across the migration.
  // storedTheme() feeds defaultMode: without it the provider booted on
  // 'system' and ignored the key ThemeToggle had written, so a reload
  // could flip the whole console back to the OS scheme mid-session.
  return (
    <MuiThemeProvider theme={consoleTheme} defaultMode={storedTheme() ?? 'system'} noSsr>
      <CssBaseline />
      {children}
    </MuiThemeProvider>
  );
}

/** Kept for call sites that need the raw mode (ThemeToggle). */
export type ConsoleMode = 'light' | 'dark';
export const THEME_STORAGE_KEY = 'idp-admin-theme';

/** Reads the pre-MUI stored preference so the first render matches. */
export function storedTheme(): 'light' | 'dark' | null {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

// Re-export for ThemeToggle's useColorScheme wiring.
export { useColorScheme } from '@mui/material/styles';
