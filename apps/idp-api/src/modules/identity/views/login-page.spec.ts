import { afterEach, describe, expect, it, vi } from 'vitest';
import { brandingUrl } from '../branding-assets.js';
import { loginPageVersion } from '#common/config/configs/app.config.js';
import { renderLoginPage } from './login-page.js';
import { renderLoginPage as renderBandPage } from './v1/band-page.js';
import { renderVaultLoginPage } from './v2/vault-page.js';
import { renderHybridLoginPage } from './v3/hybrid-page.js';
import { renderLogoVaultLoginPage } from './v4/logo-vault-page.js';

/**
 * The version system: LOGIN_PAGE_VERSION picks the generation, every
 * generation keeps the shared e2e-asserted contract (form fields, RTL,
 * brand identity, branding assets, the must-change-password step), and the
 * dispatcher normalizes anything invalid to the branch's default design.
 */

const OPTS = { uid: 'some-uid', error: null, step: null } as const;
const STEP_OPTS = {
  uid: 'some-uid',
  error: null,
  step: { userId: 'user-1' },
} as const;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('login page version selection', () => {
  it('defaults to v4 (logo inside the vault, vault on the right) when unset', () => {
    vi.stubEnv('LOGIN_PAGE_VERSION', '');
    expect(loginPageVersion()).toBe('v4');
    expect(renderLoginPage({ ...OPTS })).toBe(renderLogoVaultLoginPage({ ...OPTS }));
  });

  it('serves the v3 band×scene hybrid when v3 is configured', () => {
    vi.stubEnv('LOGIN_PAGE_VERSION', 'v3');
    expect(loginPageVersion()).toBe('v3');
    expect(renderLoginPage({ ...OPTS })).toBe(renderHybridLoginPage({ ...OPTS }));
  });

  it('serves the v2 vault scene when v2 is configured', () => {
    vi.stubEnv('LOGIN_PAGE_VERSION', 'v2');
    expect(loginPageVersion()).toBe('v2');
    expect(renderLoginPage({ ...OPTS })).toBe(renderVaultLoginPage({ ...OPTS }));
  });

  it('serves the v1 base band design when v1 is configured', () => {
    vi.stubEnv('LOGIN_PAGE_VERSION', 'v1');
    expect(loginPageVersion()).toBe('v1');
    expect(renderLoginPage({ ...OPTS })).toBe(renderBandPage({ ...OPTS }));
  });

  it('falls back to v4 on an unknown version instead of crashing the login', () => {
    vi.stubEnv('LOGIN_PAGE_VERSION', 'v99');
    expect(loginPageVersion()).toBe('v4');
    expect(renderLoginPage({ ...OPTS })).toBe(renderLogoVaultLoginPage({ ...OPTS }));
  });

  it('accepts every documented version', () => {
    for (const version of ['v1', 'v2', 'v3', 'v4'] as const) {
      vi.stubEnv('LOGIN_PAGE_VERSION', version);
      expect(loginPageVersion()).toBe(version);
    }
  });
});

describe.each([
  ['v1', renderBandPage],
  ['v2', renderVaultLoginPage],
  ['v3', renderHybridLoginPage],
  ['v4', renderLogoVaultLoginPage],
])('login page shared contract (%s)', (name, render) => {
  it('keeps the e2e-asserted form contract', () => {
    const html = render({ ...OPTS });
    expect(html).toContain(`action="/interaction/some-uid"`);
    expect(html).toMatch(/name="username"/);
    expect(html).toMatch(/name="password"/);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('آتیه‌سازان امید نسل امروز');
    expect(html).toContain(brandingUrl('logo'));
  });

  it('renders the must-change-password step against /password', () => {
    const html = render({ ...STEP_OPTS });
    expect(html).toContain('action="/interaction/some-uid/password"');
    expect(html).toMatch(/name="userId" value="user-1"/);
    expect(html).toMatch(/name="confirm"/);
  });

  it('surfaces the error message as a role=alert paragraph', () => {
    const html = render({ ...OPTS, error: 'boom' });
    expect(html).toMatch(/role="alert">boom</);
  });

  it('emits zero script tags (helmet CSP forbids inline JS)', () => {
    expect(render({ ...OPTS })).not.toMatch(/<script/);
  });
});

describe('v4: brand logo inside the vault, vault on the right', () => {
  it('places the logo inside the animated core (the logo IS the keyhole)', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    expect(html).toMatch(/class="core">\s*<div class="core-plate">/);
    expect(html).toMatch(/core-plate">\s*<img src="[^"]*\/branding\/logo\.png\?v=[0-9a-f]{8}"/);
  });

  it('carries exactly two logo <img> tags: one in the vault core, one in the phone-only chip', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    expect(html.match(/<img [^>]*branding\/logo\.png/g)).toHaveLength(2);
  });

  it('makes the vault a member of the band, directly beside the form', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    // the vault-stage must live INSIDE <main class="band">, before the form
    // column — the slot v1's logo chip occupied — so the whole composition
    // (vault · label · rule · form) centers as one unit instead of the
    // shape hanging detached off the page's right edge.
    const band = html.match(/<main class="band">([\s\S]*?)<\/main>/);
    expect(band?.[1]).toMatch(/class="vault-stage"/);
    expect(band?.[1].indexOf('vault-stage')).toBeLessThan(band?.[1].indexOf('class="form-col"'));
    // in-flow (not viewport-pinned): position relative, sized by the ladder.
    expect(html).toMatch(/\.vault-stage \{[^}]*position: relative;/s);
    expect(html).toMatch(/--vs: 260px/);
    expect(html).toMatch(/@media \(max-width: 1240px\) \{ :root \{ --vs: 210px; \} \}/);
    expect(html).toMatch(/@media \(max-width: 1000px\) \{ :root \{ --vs: 170px; \} \}/);
    // the wide elliptical orbit rings are gone (floating-void leftovers).
    expect(html).not.toMatch(/class="orbit/);
  });

  it('drops the in-band logo chip on desktop but restores it on phones', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    // desktop: chip hidden (the logo lives in the vault)…
    expect(html).toMatch(/\.logo-chip \{\s*display: none;/);
    // …mobile: the chip returns inside the max-width media query
    const mq = html.match(/@media \(max-width: 760px\) \{([\s\S]*?)\n  \}/);
    expect(mq?.[1]).toMatch(/\.logo-chip \{[^}]*display: block;/s);
  });
});

describe('v4.2: animation tempo — calm vault, livelier motes', () => {
  it('idles the vault ~2.5x slower than the original speeds', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    expect(html).toMatch(/\.vault \{[^}]*animation: vaultTilt 35s/s);
    expect(html).toMatch(/\.ring\.r1 \{ animation: spinX 22s/s);
    expect(html).toMatch(/spinY 32s/);
    expect(html).toMatch(/spinZ 42s/);
    expect(html).toMatch(/corePulse 9s/);
  });

  it('restores the original speeds on hover, layer by layer', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    expect(html).toMatch(/\.vault-stage:hover \.vault \{ animation-duration: 14s; \}/);
    expect(html).toMatch(/\.vault-stage:hover \.ring\.r1 \{ animation-duration: 9s; \}/);
    expect(html).toMatch(/\.vault-stage:hover \.ring\.r2 \{ animation-duration: 13s; \}/);
    expect(html).toMatch(/\.vault-stage:hover \.ring\.r3 \{ animation-duration: 17s; \}/);
    expect(html).toMatch(/\.vault-stage:hover \.core \{ animation-duration: 3\.6s; \}/);
  });

  it('keeps the vault stage hoverable (no pointer-events: none)', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    // :hover can only fire if the stage keeps receiving pointer events;
    // the vault's interactive layers rely on it.
    expect(html).not.toMatch(/\.vault-stage \{[^}]*pointer-events: none/s);
  });

  it('gives every mote its own faster, never-syncing duration (12 dots)', () => {
    const html = renderLogoVaultLoginPage({ ...OPTS });
    const durations = [...html.matchAll(/\.motes span:nth-child\(\d+\) \{[^}]*animation-duration: ([\d.]+)s/g)]
      .map((m) => m[1]);
    // twelve styled dots in the CSS…
    expect(durations).toHaveLength(12);
    // …and twelve <span> elements in the markup to carry them
    expect(html.match(/<span><\/span>/g)).toHaveLength(12);
    // all distinct values → dots visibly move at different speeds…
    expect(new Set(durations).size).toBe(12);
    // …each a little faster than v4.1's tempo (old range 7–11s): the slowest
    // mote (8.2s) still beats the old median (9s) — quicker, not frantic.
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
