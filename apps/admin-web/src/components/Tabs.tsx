/**
 * Tabs — the shared tab strip (docs/15 UX pass): role=tablist buttons in a
 * join group, consistent with the page toolbars. Rendering stays with the
 * caller (`active === key && <…>`) so each tab owns its own state mounts.
 */
export function Tabs({
  tabs,
  active,
  onChange,
}: {
  tabs: { key: string; label: string }[];
  active: string;
  onChange: (key: string) => void;
}) {
  return (
    <div role="tablist" className="join" aria-label="sections">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={active === t.key}
          className={`join-item btn btn-sm ${active === t.key ? 'btn-primary' : 'btn-ghost'}`}
          onClick={() => onChange(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
