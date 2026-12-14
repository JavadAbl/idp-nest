import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { IconButton } from '@mui/material';

/**
 * Minimal toast layer: success/error/neutral feedback that auto-dismisses.
 * MUI IconButton for the dismiss affordance (docs/16 phase 1); the
 * .toasts/.toast/.toast-* classes stay (test contracts, styles.css) and
 * carry the visuals via the bridged semantic vars.
 */
export type ToastKind = 'ok' | 'error' | 'info';

interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

interface ToastApi {
  toast: (text: string, kind?: ToastKind) => void;
}

const ToastContext = createContext<ToastApi>({ toast: () => undefined });

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

const DISMISS_MS = 4000;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((text: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, kind, text }]); // max 4 stacked
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), DISMISS_MS);
  }, []);

  const api = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" role="region" aria-label="notifications">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            <span>{t.text}</span>
            <IconButton
              aria-label="dismiss"
              size="small"
              onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}
              sx={{ ml: 'auto', py: 0, px: 0.5 }}
            >
              <span aria-hidden>×</span>
            </IconButton>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
