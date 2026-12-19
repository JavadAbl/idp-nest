import { afterEach, describe, expect, it, vi } from 'vitest';
import { brandingUrl } from '../branding-assets.js';
import { loginPageVersion } from '#common/config/configs/app.config.js';
import { renderLoginPage } from './login-page.js';
import { renderLoginPage as renderBandPage } from './v1/band-page.js';
import { renderVaultLoginPage } from './v2/vault-page.js';
import { renderHybridLoginPage } from './v3/hybrid-page.js';

/**
 * The version system: LOGIN_PAGE_VERSION picks the generation, every
 * generation keeps the shared e2e-asserted contract (form fields, RTL,
 * brand identity, branding assets, the must-change-password step), and the
 * dispatcher normalizes anything invalid to v1 — the base design.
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
  it('defaults to v3 (the merged band×scene hybrid) when unset', () => {
    vi.stubEnv('LOGIN_PAGE_VERSION', '');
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

  it('falls back to v3 on an unknown version instead of crashing the login', () => {
    vi.stubEnv('LOGIN_PAGE_VERSION', 'v99');
    expect(loginPageVersion()).toBe('v3');
    expect(renderLoginPage({ ...OPTS })).toBe(renderHybridLoginPage({ ...OPTS }));
  });

  it('accepts every documented version', () => {
    for (const version of ['v1', 'v2', 'v3'] as const) {
      vi.stubEnv('LOGIN_PAGE_VERSION', version);
      expect(loginPageVersion()).toBe(version);
    }
  });
});

describe.each([
  ['v1', renderBandPage],
  ['v2', renderVaultLoginPage],
  ['v3', renderHybridLoginPage],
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
