import { type ReactNode } from 'react';
import { Tab, Tabs as MuiTabs } from '@mui/material';

/**
 * Tabs (docs/16 phase 5) — MUI Tabs/Tab, same props contract as the
 * daisyUI-era component (key → label + panel, controlled). The old
 * implementation was welded to daisyUI's IMMEDIATE-SIBLING selector —
 * MUI needs no such structure. Only the ACTIVE panel renders
 * (conditional content, not hidden divs), so no duplicate panels or
 * surprise data fetches on modal open. role="tab" + aria-selected are
 * native MUI Tab semantics, so `getByRole('tab', { name })` queries
 * keep working.
 */
export function Tabs({
  tabs,
  active,
  onChange,
  className = '',
}: {
  /** key → tab label + panel; only the active tab's panel renders */
  tabs: { key: string; label: ReactNode; content: ReactNode }[];
  active: string;
  onChange: (key: string) => void;
  className?: string;
}) {
  const idx = Math.max(0, tabs.findIndex((t) => t.key === active));
  return (
    <div className={className}>
      <MuiTabs
        value={active}
        onChange={(_, key: string) => onChange(key)}
        variant="scrollable"
        scrollButtons={false}
      >
        {tabs.map((t) => (
          <Tab key={t.key} value={t.key} label={t.label} sx={{ minHeight: 40, minWidth: 96 }} />
        ))}
      </MuiTabs>
      {/* active panel below the strip; inactive panels stay unmounted */}
      <div className="border-t border-base-300 bg-base-100 p-4">{tabs[idx].content}</div>
    </div>
  );
}
