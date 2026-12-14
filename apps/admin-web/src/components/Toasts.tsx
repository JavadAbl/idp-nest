import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconButton } from '@mui/material';

/**
 * Minimal toast layer: success/error/neutral feedback that auto-dismisses.
 * MUI IconButton for the dismiss affordance (docs/16 phase 1); the
 * .toasts/.toast/.toast-* classes stay (test contracts, styles.css) and
 * carry the visuals via the bridged semantic vars.
 *
 * The layer portals into a <slot> appended to document.body. MUI's
 * ModalManager aria-hides every body-level sibling while a Dialog is
 * open — EXCEPT elements on W3C's can't-be-hidden list, which includes
 * SLOT (aria-hidden is invalid on it per the ARIA in HTML spec, so MUI
 * skips it). slot is display:contents, so the fixed-position .toasts
 * region inside still anchors to the viewport and toasts fired from
 * inside dialogs (revokes, grants, API errors) stay visible to users,
 * screen readers and tests.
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
  const [layer] = useState(() => {
    // Created once per provider mount, appended to body. The SLOT tag is
    // the escape hatch (see comment above); role/aria-label keep the
    // region semantics the tests pin on.
    const el = document.createElement('slot');
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'notifications');
    document.body.appendChild(el);
    return el;
  });

  const toast = useCallback((text: string, kind: ToastKind = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, kind, text }]); // max 4 stacked
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), DISMISS_MS);
  }, []);

  const api = useMemo(() => ({ toast }), [toast]);

  // Remove the layer on unmount (tests remount providers per test).
  useEffect(() => () => layer.remove(), [layer]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {createPortal(
        <div className="toasts">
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
        </div>,
        layer,
      )}
    </ToastContext.Provider>
  );
}
