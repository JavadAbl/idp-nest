import { Fragment, type ReactNode } from 'react';

/**
 * Tabs — daisyUI 5's tabs component, lift style (daisyui.com/components/tab):
 * `.tabs.tabs-lift` wrapping alternating `.tab` and `.tab-content` elements.
 * daisyUI couples them through the IMMEDIATE-SIBLING selector — the active
 * tab (`.tab-active` / `[aria-selected=true]` / a checked radio) shows the
 * `.tab-content` that directly follows it. That structure is required: a
 * wrapper div around a pair, or content rendered elsewhere, breaks the
 * `+ .tab-content` rule and nothing displays.
 *
 * We use the docs' button variant (`aria-selected`, their recommended
 * controlled pattern) rather than the radio-input one: radios drive the
 * switch through pure CSS but need EVERY tab's content mounted (daisyUI
 * only hides the inactive ones), which would duplicate each panel in the
 * DOM and fire its data fetches on modal open. Buttons keep content
 * conditional — only the active panel renders.
 *
 * Only the ACTIVE tab renders its content div, and it is rendered as the
 * tab's direct next sibling, so the `+` selector matches it; inactive tabs
 * simply have no content sibling to show.
 */
export function Tabs({
  tabs,
  active,
  onChange,
}: {
  /** key → tab label + panel; the panel of the active tab renders as its sibling */
  tabs: { key: string; label: ReactNode; content: ReactNode }[];
  active: string;
  onChange: (key: string) => void;
}) {
  return (
    <div className="tabs tabs-lift w-full">
      {tabs.map((t) => (
        <Fragment key={t.key}>
          <button
            type="button"
            role="tab"
            className="tab"
            aria-selected={active === t.key}
            onClick={() => onChange(t.key)}
          >
            {t.label}
          </button>
          {active === t.key && (
            <div className="tab-content border-base-300 bg-base-100 p-4">{t.content}</div>
          )}
        </Fragment>
      ))}
    </div>
  );
}
