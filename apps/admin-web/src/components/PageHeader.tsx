import type { ReactNode } from 'react';

/**
 * PageHeader — the shared page top: name, primary actions, and grid
 * filters. Descriptional prose lives in the page body, not the header;
 * the header hugs the topbar (no top margin) and stays on one row so
 * the name, the primary buttons and the filters read as one control
 * strip over the data grid.
 */
export function PageHeader({
  title,
  actions,
  filters,
}: {
  title: string;
  /** primary actions for the page (create, refresh, …) */
  actions?: ReactNode;
  /** filters bound to the page's data grid (search, selects, toggles) */
  filters?: ReactNode;
}) {
  return (
    <div className="page-header">
      {/* h2 matches the repo's page-title convention (tests pin level 2;
          the app shell owns the single h1). */}
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      {filters && <div className="page-filters">{filters}</div>}
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
