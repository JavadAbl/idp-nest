import type { ReactNode } from 'react';
import { Dialog, DialogActions, DialogContent, DialogTitle, IconButton } from '@mui/material';
import { X } from 'lucide-react';

/**
 * Modal (docs/16 phase 3) — MUI Dialog underneath; same props contract
 * as the daisyUI-era component so all 7 consumers are unchanged.
 *
 * MUI gives us for free what the hand-rolled version had to maintain:
 * role="dialog" aria-modal wiring, Escape-to-close, backdrop click,
 * page scroll lock, focus trap and focus restore to the trigger. Callers
 * mount it conditionally (render-while-open), so it stays uncontrolled:
 * onClose is the only exit path.
 */
export function Modal({
  title,
  description,
  onClose,
  size = 'md',
  footer,
  children,
}: {
  title: string;
  /** Optional one-liner under the title (aria-describedby target). */
  description?: string;
  onClose: () => void;
  /** Width steps: sm 400 / md 640(px default paper) / lg 2xl / xl 5xl. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Pinned footer row (form actions / confirm buttons) above the edge. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const maxWidth =
    size === 'sm' ? 'sm' : size === 'lg' ? 'lg' : size === 'xl' ? 'xl' : 'md';

  return (
    <Dialog
      open
      onClose={(_, reason) => {
        // backdrop click and Escape both close; no disabled reasons.
        if (reason === 'backdropClick' || reason === 'escapeKeyDown') onClose();
      }}
      fullWidth={size !== 'sm'}
      maxWidth={maxWidth}
      scroll="paper"
      aria-describedby={description ? 'modal-description' : undefined}
      sx={{
        '& .MuiDialog-paper': {
          display: 'flex',
          flexDirection: 'column',
          borderRadius: '10px',
          // min-h keeps tabbed dialogs from collapsing/jumping when a
          // sparse tab follows a dense one (carried over from the daisy
          // modal-box contract, docs/15).
          minHeight: '16rem',
        },
      }}
    >
      <DialogTitle
        component="div"
        sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 2, pb: 1.5 }}
      >
        <div>
          <h3 className="font-semibold">{title}</h3>
          {description && (
            <p id="modal-description" className="hint mt-0.5">
              {description}
            </p>
          )}
        </div>
        <IconButton aria-label="close dialog" onClick={onClose} size="small" sx={{ mt: -0.5 }}>
          <X className="size-4" aria-hidden />
        </IconButton>
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {children}
      </DialogContent>
      {footer && <DialogActions sx={{ px: 3, pb: 2 }}>{footer}</DialogActions>}
    </Dialog>
  );
}
