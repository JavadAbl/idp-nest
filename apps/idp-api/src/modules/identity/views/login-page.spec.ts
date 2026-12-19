import { describe, expect, it } from 'vitest';
import { brandingUrl } from '../branding-assets.js';
import { renderLoginPage } from './login-page.js';

/**
 * The single branded login page contract: form fields, RTL, brand identity,
 * branding assets, the must-change-password step, and the logo-in-vault
 * layout with its animation tempo.
 */

const OPTS = { uid: 'some-uid', error: null, step: null } as const;
const STEP_OPTS = {
  uid: 'some-uid',
  error: null,
  step: { userId: 'user-1' },
} as const;

describe('login page shared contract', () => {
  it('keeps the e2e-asserted form contract', () => {
    const html = renderLoginPage({ ...OPTS });
    expect(html).toContain(`action="/interaction/some-uid"`);
    expect(html).toMatch(/name="username"/);
    expect(html).toMatch(/name="password"/);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('آتیه‌سازان امید نسل امروز');
    expect(html).toContain(brandingUrl('logo'));
  });

  it('renders the must-change-password step against /password', () => {
    const html = renderLoginPage({ ...STEP_OPTS });
    expect(html).toContain('action="/interaction/some-uid/password"');
    expect(html).toMatch(/name="userId" value="user-1"/);
    expect(html).toMatch(/name="confirm"/);
  });

  it('surfaces the error message as a role=alert paragraph', () => {
    const html = renderLoginPage({ ...OPTS, error: 'boom' });
    expect(html).toMatch(/role="alert">boom</);
  });

  it('emits zero script tags (helmet CSP forbids inline JS)', () => {
    expect(renderLoginPage({ ...OPTS })).not.toMatch(/<script/);
  });
});

describe('brand logo inside the vault, vault on the right', () => {
  it('places the logo inside the animated core (the logo IS the keyhole)', () => {
    const html = renderLoginPage({ ...OPTS });
    expect(html).toMatch(/class="core">\s*<div class="core-plate">/);
    expect(html).toMatch(/core-plate">\s*<img src="[^"]*\/branding\/logo\.png\?v=[0-9a-f]{8}"/);
  });

  it('carries exactly two logo <img> tags: one in the vault core, one in the phone-only chip', () => {
    const html = renderLoginPage({ ...OPTS });
    expect(html.match(/<img [^>]*branding\/logo\.png/g)).toHaveLength(2);
  });

  it('makes the vault a member of the band, directly beside the form', () => {
    const html = renderLoginPage({ ...OPTS });
    // the vault-stage must live INSIDE <main class="band">, before the form
    // column — the slot the old logo chip occupied — so the whole
    // composition (vault · label · rule · form) centers as one unit instead
    // of the shape hanging detached off the page's right edge.
    const band = html.match(/<main class="band">([\s\S]*?)<\/main>/);
    expect(band?.[1]).toMatch(/class="vault-stage"/);
    const bandInner = band?.[1] ?? '';
    expect(bandInner.indexOf('vault-stage')).toBeLessThan(bandInner.indexOf('class="form-col"'));
    // in-flow (not viewport-pinned): position relative, sized by the ladder.
    expect(html).toMatch(/\.vault-stage \{[^}]*position: relative;/s);
    expect(html).toMatch(/--vs: 260px/);
    expect(html).toMatch(/@media \(max-width: 1240px\) \{ :root \{ --vs: 210px; \} \}/);
    expect(html).toMatch(/@media \(max-width: 1000px\) \{ :root \{ --vs: 170px; \} \}/);
    // the wide elliptical orbit rings are gone (floating-void leftovers).
    expect(html).not.toMatch(/class="orbit/);
  });

  it('drops the in-band logo chip on desktop but restores it on phones', () => {
    const html = renderLoginPage({ ...OPTS });
    // desktop: chip hidden (the logo lives in the vault)…
    expect(html).toMatch(/\.logo-chip \{\s*display: none;/);
    // …mobile: the chip returns inside the max-width media query
    const mq = html.match(/@media \(max-width: 760px\) \{([\s\S]*?)\n  \}/);
    expect(mq?.[1]).toMatch(/\.logo-chip \{[^}]*display: block;/s);
  });
});

describe('animation tempo — calm vault, livelier motes', () => {
  it('idles the vault at constant, calm speeds', () => {
    const html = renderLoginPage({ ...OPTS });
    expect(html).toMatch(/\.vault \{[^}]*animation: vaultTilt 35s/s);
    expect(html).toMatch(/\.ring\.r1 \{ animation: spinX 22s/s);
    expect(html).toMatch(/spinY 32s/);
    expect(html).toMatch(/spinZ 42s/);
    expect(html).toMatch(/corePulse 9s/);
  });

  it('never retimes animations on hover (duration changes snap a running animation)', () => {
    const html = renderLoginPage({ ...OPTS });
    // CSS progress = elapsed/duration; changing animation-duration mid-flight
    // reassigns the phase, which reads as the vault animation resetting.
    expect(html).not.toMatch(/^\s*\.vault-stage:hover[^{}]*\{[^}]*animation(?:-duration)?\s*:/m);
  });

  it('uses a glow/brightness hover affordance instead, layer by layer', () => {
    const html = renderLoginPage({ ...OPTS });
    expect(html).toMatch(/\.vault-stage:hover \.ring \{[^}]*border-color:/s);
    expect(html).toMatch(/\.vault-stage:hover \.ring \{[^}]*box-shadow:/s);
    expect(html).toMatch(/\.vault-stage:hover \.core-plate \{[^}]*transform: scale\(1\.05\);/s);
  });

  it('keeps the vault stage hoverable (no pointer-events: none)', () => {
    const html = renderLoginPage({ ...OPTS });
    // :hover can only fire if the stage keeps receiving pointer events;
    // the vault's interactive layers rely on it.
    expect(html).not.toMatch(/\.vault-stage \{[^}]*pointer-events: none/s);
  });

  it('gives every mote its own faster, never-syncing duration (12 dots)', () => {
    const html = renderLoginPage({ ...OPTS });
    const durations = [...html.matchAll(/\.motes span:nth-child\(\d+\) \{[^}]*animation-duration: ([\d.]+)s/g)]
      .map((m) => m[1]);
    // twelve styled dots in the CSS…
    expect(durations).toHaveLength(12);
    // …and twelve <span> elements in the markup to carry them
    expect(html.match(/<span><\/span>/g)).toHaveLength(12);
    // all distinct values → dots visibly move at different speeds…
    expect(new Set(durations).size).toBe(12);
    // …each a little faster than the earlier tempo (old range 7–11s): the
    // slowest mote (8.2s) still beats the old median (9s) — quicker, not
    // frantic.
    for (const d of durations) expect(parseFloat(d)).toBeLessThan(8.3);
    // staggered negative delays keep the phase spread from syncing
    const delays = [...html.matchAll(/\.motes span:nth-child\(\d+\) \{[^}]*animation-delay: (-?[\d.]+)s/g)]
      .map((m) => m[1]);
    expect(delays).toHaveLength(12);
    expect(delays.every((d) => parseFloat(d) < 0)).toBe(true);
    // each dot also pins its own spot on the page, so no two glints stack
    const positions = [...html.matchAll(/\.motes span:nth-child\(\d+\) \{ left: (\d+)%; top: (\d+)%;/g)]
      .map((m) => `${m[1]},${m[2]}`);
    expect(new Set(positions).size).toBe(12);
  });
});
