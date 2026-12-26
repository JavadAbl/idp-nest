import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Brand asset registry — the single source of truth for the bundled images,
 * webfonts and progressive-enhancement script behind the SSO login page
 * (docs/02 step 3).
 *
 * Both the controller (which streams the files) and the view (which links to
 * them) import this module, so the URLs rendered into login-page.ts can never
 * drift from the files the controller actually serves.
 *
 * Why a content hash in the URL: the /branding/* routes answer with a
 * year-long `immutable` Cache-Control — that is the whole point of shipping
 * them inside the build instead of fetching from a CDN. The cost of
 * `immutable` is that a URL which does not change keeps serving the old bytes
 * until it expires, so replacing logo.png or a woff2 would reach no returning
 * browser. Appending `?v=<hash of the bytes>` fixes that: new bytes ⇒ new URL
 * ⇒ new fetch. Reverting an asset reinstates its old hash, which is still
 * correct, because the cached entry then matches the bytes on disk again.
 */

/**
 * The branding/ asset dir sits next to the compilation root, NOT next to this
 * file: src/branding in dev (tsx), dist/branding in prod. Walk up from this
 * module until a directory containing branding/atie-logo.png is found, so both
 * layouts (and any future nesting) resolve without config.
 */
function findAssetDir(from: string): string {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, 'branding');
    if (existsSync(join(candidate, 'atie-logo.png'))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  // Fall back to the expected-in-prod location; the controller stats each file
  // before streaming it, so a wrong guess surfaces as a clean 404, not a crash.
  return join(from, 'branding');
}

export const BRANDING_ASSET_DIR = findAssetDir(dirname(fileURLToPath(import.meta.url)));

/** Route segment ⇒ bytes. `route` is also the public path under /branding. */
export const BRANDING_ASSETS = {
  logo: { route: 'logo.png', file: 'atie-logo.png', contentType: 'image/png' },
  vazirRegular: { route: 'Vazirmatn-Regular.woff2', file: 'Vazirmatn-Regular.woff2', contentType: 'font/woff2' },
  vazirBold: { route: 'Vazirmatn-Bold.woff2', file: 'Vazirmatn-Bold.woff2', contentType: 'font/woff2' },
  // Progressive enhancement for the login page: vault hover speed-up via
  // the Web Animations API. Same-origin, so helmet's default script-src
  // 'self' allows it; inline scripts stay forbidden.
  loginPageScript: { route: 'login-page.js', file: 'login-page.js', contentType: 'text/javascript' },
  // Progressive enhancement for the all-apps logout page: auto-submits the
  // provider's xsrf form with logout=yes so the user only sees a brief
  // "please wait" hop. Only linked when the request carried a valid
  // id_token_hint (logout CSRF protection).
  logoutPageScript: { route: 'logout-page.js', file: 'logout-page.js', contentType: 'text/javascript' },
} as const;

export type BrandingAssetKey = keyof typeof BRANDING_ASSETS;

/**
 * Hash of every asset's bytes, truncated to 8 hex chars — enough to distinguish
 * releases without making the URLs noisy. Names are folded in so swapping two
 * files of equal size still changes the result.
 *
 * A read failure contributes the literal 'missing' rather than aborting: the
 * page must still render (the controller will 404 that one asset), and boot
 * must not fail over a missing decorative file.
 */
function contentVersion(): string {
  const hash = createHash('sha256');
  for (const asset of Object.values(BRANDING_ASSETS)) {
    hash.update(asset.file);
    try {
      hash.update(readFileSync(join(BRANDING_ASSET_DIR, asset.file)));
    } catch {
      hash.update('missing');
    }
  }
  return hash.digest('hex').slice(0, 8);
}

export const BRANDING_ASSET_VERSION = contentVersion();

/**
 * The public URL for one asset, cache-busted. Use this everywhere the login
 * page references an asset instead of hand-writing "/branding/…", so the
 * `?v=` stays in sync with the bytes.
 */
export function brandingUrl(key: BrandingAssetKey): string {
  return `/branding/${BRANDING_ASSETS[key].route}?v=${BRANDING_ASSET_VERSION}`;
}
