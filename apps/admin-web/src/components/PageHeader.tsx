import type { ReactNode } from 'react';

/**
 * PageHeader — the shared page top (docs/15 G6): title + description +
 * actions slot. One look for every page instead of ad-hoc headings.
 */
export function PageHeader({
  title,
  desc,
  actions,
}: {
  title: string;
  desc?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        {/* h2 matches the repo's page-title convention (tests pin level 2;
            the app shell owns the single h1). */}
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        {desc && <p className="page-desc">{desc}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </div>
  );
}
