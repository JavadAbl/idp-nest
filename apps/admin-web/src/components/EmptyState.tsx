import { Inbox } from 'lucide-react';

/**
 * EmptyState — the one empty-table/no-results look (docs/15 §4):
 * icon + title + hint. Every page uses it for zero rows so the console
 * explains itself instead of rendering a bare table skeleton.
 */
export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
      <Inbox className="h-8 w-8 text-base-content/30" aria-hidden />
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="hint max-w-sm">{hint}</p>}
    </div>
  );
}
