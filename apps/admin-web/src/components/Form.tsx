import type { ReactNode } from 'react';

/**
 * Form system (docs/15 §5) — thin typed wrappers over the shared .field
 * classes so every page assembles label/input/help/error identically.
 * The CSS classes stay the source of truth (tests assert on them);
 * these components only enforce the layout contract in JSX.
 */

export function FormField({
  label,
  help,
  error,
  children,
  className = '',
}: {
  label: string;
  help?: string;
  error?: string | null;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`field ${className}`}>
      <span className="label-text">{label}</span>
      {children}
      {help && !error && <span className="field-help">{help}</span>}
      {error && <span className="field-error" role="alert">{error}</span>}
    </label>
  );
}

export function FormGrid({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`form-grid ${className}`}>{children}</div>;
}

export function FormActions({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`form-actions ${className}`}>{children}</div>;
}
