import { type ReactNode } from 'react';
import {
  createTheme,
  ThemeProvider as MuiThemeProvider,
} from '@mui/material/styles';
import { CssBaseline } from '@mui/material';

/**
 * The console theme (docs/16 §3) — MUI 9 with CSS-variables mode, both
 * color schemes, and the palette captured from daisyUI's own light/dark
 * theme files (values extracted programmatically from the shipped
 * oklch vars, not redesigned). Visual continuity with the daisyUI era
 * is the goal: same hues, same density, same radii.
 *
 * Var wiring: MUI's cssVariables mode emits every palette slot as
 * `--mui-palette-*` custom properties; styles.css's `@theme inline`
 * block maps daisy's semantic utilities (bg-base-100, text-primary, …)
 * onto those vars, so existing utility usage keeps resolving — and
 * keeps switching with the scheme — after daisyUI is removed.
 */

// daisyUI light theme (oklch → hex via culori; see docs/16 §3.1)
const light = {
  base100: '#ffffff',
  base200: '#f8f8f8',
  base300: '#eeeeee',
  baseContent: '#18181b',
  primary: '#422ad5',
  primaryContent: '#e0e7ff',
  secondary: '#f43098',
  accent: '#00d3bb',
  neutral: '#09090b',
  info: '#00bafe',
  success: '#00d390',
  warning: '#fcb700',
  error: '#ff627d',
};

// daisyUI dark theme
const dark = {
  base100: '#1d232a',
  base200: '#191e24',
  base300: '#15191e',
  baseContent: '#ecf9ff',
  primary: '#605dff',
  primaryContent: '#edf1fe',
  secondary: '#f43098',
  accent: '#00d3bb',
  neutral: '#09090b',
  info: '#00bafe',
  success: '#00d390',
  warning: '#fcb700',
  error: '#ff627d',
};

function scheme(t: typeof light) {
  return {
    palette: {
      primary: { main: t.primary, contrastText: '#ffffff' },
      secondary: { main: t.secondary },
      error: { main: t.error, contrastText: '#ffffff' },
      warning: { main: t.warning, contrastText: t === light ? '#3d2501' : '#141a00' },
      success: { main: t.success, contrastText: '#ffffff' },
      info: { main: t.info, contrastText: '#ffffff' },
      background: { default: t.base100, paper: t.base100 },
      divider: t.base300,
      text: {
        primary: t.baseContent,
        secondary: `${t.baseContent}99`,
        disabled: `${t.baseContent}59`,
      },
    },
  };
}

export const consoleTheme = createTheme({
  cssVariables: { colorSchemeSelector: 'data' },
  colorSchemes: { light: scheme(light), dark: scheme(dark) },
  typography: {
    // daisyUI's default body is 16px but the console's pages lean on
    // text-sm (14px) for table/label density; 14px root keeps that
    // rhythm without per-component overrides.
    fontSize: 14,
    fontFamily: [
      'Inter',
      'ui-sans-serif',
      'system-ui',
      'sans-serif',
      '"Segoe UI"',
      'Roboto',
      '"Helvetica Neue"',
      'Arial',
      '"Noto Sans"',
      '"Liberation Sans"',
    ].join(', '),
    button: {
      // NEVER uppercase: docs/16 G2 — accessible names come from the
      // text, and MUI's default would visually rename every button.
      textTransform: 'none' as const,
    },
  },
  shape: { borderRadius: 8 },
  components: {
    MuiButton: {
      defaultProps: { disableElevation: true },
      styleOverrides: {
        root: { minWidth: 0 },
        sizeSmall: { padding: '4px 10px', fontSize: '0.8125rem' },
      },
    },
    // Hold the 36px compact row contract (docs/15 --row-h tokens):
    // Table small size + taut cell padding.
    MuiTableCell: {
      styleOverrides: { root: { padding: '6px 12px' }, sizeSmall: { padding: '5px 10px' } },
    },
    MuiPaper: {
      styleOverrides: { root: { backgroundImage: 'none' } },
    },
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
