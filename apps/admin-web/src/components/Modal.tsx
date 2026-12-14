import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

/**
 * Dialog on daisyUI's modal component (`.modal` / `.modal-box` /
 * `.modal-backdrop`), which brings the open/close animation, the page
 * scroll lock and the backdrop layer. Two things it does NOT do for the
 * div-based variant, so we add them here:
 *
 * - Escape to close (only the native <dialog>/popover variants get that
 *   for free),
 * - focus: move into the dialog on open, restore to the trigger on unmount.
 *
 * Mounted only while open (callers render it conditionally), so `.modal-open`
 * is always applied — there is no separate open/closed state to sync.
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
  /** daisyUI's .modal-box is max-w-lg; wider dialogs opt in. */
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Pinned footer row (form actions / confirm buttons) above the edge. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const titleId = useId();
  const descId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<Element | null>(null);

  // Remember the trigger so keyboard users land back on it after closing.
  useEffect(() => {
    restoreTo.current = document.activeElement;
    const first = panel.current?.querySelector<HTMLElement>(
      'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button',
    );
    first?.focus();
    return () => {
      if (restoreTo.current instanceof HTMLElement) restoreTo.current.focus();
    };
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal modal-open modal-middle">
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        className={`modal-box flex flex-col p-0 ${size === 'sm' ? 'max-w-sm' : ''} ${size === 'lg' ? 'max-w-2xl' : ''} ${size === 'xl' ? 'max-w-5xl w-11/12' : ''}`}
      >
        <header className="flex items-start justify-between gap-3 border-b border-base-300 px-5 py-3">
          <div>
            <h3 id={titleId} className="font-semibold">
              {title}
            </h3>
            {description && (
              <p id={descId} className="hint mt-0.5">
                {description}
              </p>
            )}
          </div>
          <button type="button" className="btn btn-ghost btn-square btn-xs" onClick={onClose} aria-label="close dialog">
            <X className="size-4" aria-hidden />
          </button>
        </header>
        {/* min-h keeps tabbed dialogs from collapsing/jumping when a sparse
            tab (e.g. a short Overview) follows a dense one (the claim tree);
            every current consumer is a multi-tab or table dialog. */}
        <div className="flex min-h-64 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <footer className="form-actions px-5">{footer}</footer>
        )}
      </div>
      {/* Backdrop click target. The dimmed background itself is painted by
          .modal-open, so this layer only needs to be clickable. */}
      <div className="modal-backdrop" aria-hidden="true">
        <button type="button" tabIndex={-1} className="h-full w-full" onClick={onClose} />
      </div>
    </div>
  );
}
