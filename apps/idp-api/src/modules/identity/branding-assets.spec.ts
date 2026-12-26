import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { BRANDING_ASSETS, BRANDING_ASSET_DIR, BRANDING_ASSET_VERSION, brandingUrl } from './branding-assets.js';
import { renderLoginPage } from './views/login-page.js';

describe('branding asset registry', () => {
  it('resolves an asset dir that actually holds the bundled files', () => {
    // Guards the dev (src/branding) vs prod (dist/branding) walk-up: if the
    // search depth or layout changes, the login page silently loses its logo.
    expect(existsSync(join(BRANDING_ASSET_DIR, 'atie-logo.png'))).toBe(true);
    expect(existsSync(join(BRANDING_ASSET_DIR, 'Vazirmatn-Regular.woff2'))).toBe(true);
    expect(existsSync(join(BRANDING_ASSET_DIR, 'login-page.js'))).toBe(true);
    expect(existsSync(join(BRANDING_ASSET_DIR, 'logout-page.js'))).toBe(true);
  });

  it('derives a short content hash used as the cache-busting token', () => {
    expect(BRANDING_ASSET_VERSION).toMatch(/^[0-9a-f]{8}$/);
  });

  it('builds versioned URLs for every asset', () => {
    expect(brandingUrl('logo')).toBe(`/branding/logo.png?v=${BRANDING_ASSET_VERSION}`);
    expect(brandingUrl('vazirRegular')).toBe(`/branding/Vazirmatn-Regular.woff2?v=${BRANDING_ASSET_VERSION}`);
    expect(brandingUrl('vazirBold')).toBe(`/branding/Vazirmatn-Bold.woff2?v=${BRANDING_ASSET_VERSION}`);
    expect(brandingUrl('loginPageScript')).toBe(`/branding/login-page.js?v=${BRANDING_ASSET_VERSION}`);
    expect(brandingUrl('logoutPageScript')).toBe(`/branding/logout-page.js?v=${BRANDING_ASSET_VERSION}`);
  });

  it('keeps the public route aligned with the route the controller serves', () => {
    for (const asset of Object.values(BRANDING_ASSETS)) {
      expect(brandingUrl(Object.keys(BRANDING_ASSETS).find((k) => BRANDING_ASSETS[k as keyof typeof BRANDING_ASSETS] === asset) as keyof typeof BRANDING_ASSETS)).toContain(
        `/branding/${asset.route}?v=`,
      );
    }
  });
});

describe('login page asset references', () => {
  it('never emits an unversioned /branding URL', () => {
    // The routes are `immutable` for a year, so an unversioned URL pins stale
    // bytes. This is the regression that left the branding 404s stuck in dev.
    const html = renderLoginPage({ uid: 'uid', error: null, step: null });
    const refs = [...html.matchAll(/\/branding\/[^\s"')]+/g)].map((m) => m[0]);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      // Skip the explanatory comment inside the stylesheet.
      if (ref.includes('*.woff2')) continue;
      expect(ref).toMatch(/\?v=[0-9a-f]{8}$/);
    }
  });

  it('references the logo and both font weights', () => {
    const html = renderLoginPage({ uid: 'uid', error: null, step: null });
    expect(html).toContain(brandingUrl('logo'));
    expect(html).toContain(brandingUrl('vazirRegular'));
    expect(html).toContain(brandingUrl('vazirBold'));
  });
});
