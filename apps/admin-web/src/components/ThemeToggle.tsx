import { Moon, Sun } from 'lucide-react';
import { IconButton, Tooltip } from '@mui/material';
import { useColorScheme } from '@mui/material/styles';

/**
 * ThemeToggle — moved here from the removed Topbar. Dark mode rides
 * MUI's useColorScheme (setMode); the preference keeps the same
 * localStorage key ('idp-admin-theme') so existing admins don't lose
 * their choice. The toggle's aria-labels are pinned by the UI contract.
 */
const THEME_KEY = 'idp-admin-theme';

export function ThemeToggle() {
  const { mode, setMode } = useColorScheme();
  const dark = mode === 'dark';

  function toggleTheme() {
    const next = dark ? 'light' : 'dark';
    setMode(next);
    localStorage.setItem(THEME_KEY, next);
  }

  return (
    <Tooltip title={dark ? 'Switch to light mode' : 'Switch to dark mode'}>
      <IconButton
        aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
        onClick={toggleTheme}
        size="small"
      >
        {dark ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
      </IconButton>
    </Tooltip>
  );
}
