import { useState, type FormEvent } from 'react';
import { Box, Button, CircularProgress, Paper, TextField, Typography } from '@mui/material';
import { useAuth } from '../auth/AuthContext.js';

/**
 * The IdP admin console login — credentials → POST /api/auth/admin-token →
 * Bearer. The admin is an env-defined identity on the IdP
 * (IDP_ADMIN_USERNAME / IDP_ADMIN_PASSWORD), independent of local and AD
 * users: no SSO/OIDC login, no DB user row, works in every environment.
 * MUI conversion docs/16 phase 2; the h1 accessible name and the error
 * role=alert are pinned by App.test.
 */
export function LoginPage() {
  const { login } = useAuth();
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box className="grid min-h-screen place-items-center bg-neutral text-neutral-content">
      <Paper
        component="form"
        className="w-90 max-w-[90vw]"
        onSubmit={submit}
        sx={{ borderRadius: '10px', p: 4, display: 'flex', flexDirection: 'column', gap: 2 }}
      >
        <Typography variant="h5" component="h1" sx={{ fontWeight: 700 }}>
          IdP Admin Console
        </Typography>
        {error && <p className="error" role="alert">{error}</p>}
        <TextField
          label="Username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoComplete="username"
          required
          size="small"
          fullWidth
        />
        <TextField
          label="Password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
          size="small"
          fullWidth
        />
        <Button
          type="submit"
          variant="contained"
          color="primary"
          disabled={busy}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : null}
        >
          Sign in
        </Button>
        <p className="hint text-center">
          the IdP admin is configured in the IdP's .env — not a local or AD user
        </p>
      </Paper>
    </Box>
  );
}
