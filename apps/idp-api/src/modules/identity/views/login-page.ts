/**
 * Login page dispatcher — picks the generation configured by
 * LOGIN_PAGE_VERSION (validated in app.config.ts, default v1):
 *
 *   v1  views/v1/band-page.ts   the original band layout (the base design)
 *   v2  views/v2/vault-page.ts   the animated 3D-vault scene, glass card
 *   v3  views/v3/hybrid-page.ts band layout × animated scene (v2's layers
 *                               wrapped around v1's band structure)
 *
 * The controllers import ONLY this module (renderLoginPage), so switching
 * generations never touches request-handling code. Every version must keep
 * the shared contract: POST /interaction/:uid with name="username"/
 * name="password", the must-change-password step, dir="rtl" Persian, the
 * brand name + /branding/logo.png on the same render, zero JavaScript.
 */

import { loginPageVersion } from '#common/config/configs/app.config.js';
import { renderLoginPage as renderBandPage } from './v1/band-page.js';
import { renderVaultLoginPage } from './v2/vault-page.js';
import { renderHybridLoginPage } from './v3/hybrid-page.js';

/** Backing renderers, exported for tests that need a specific generation. */
export const LOGIN_PAGE_RENDERERS = {
  v1: renderBandPage,
  v2: renderVaultLoginPage,
  v3: renderHybridLoginPage,
} as const;

/** The full HTML page for the configured generation. */
export function renderLoginPage(opts: {
  uid: string;
  error: string | null;
  step: { userId: string } | null;
}): string {
  const version = loginPageVersion();
  switch (version) {
    case 'v2':
      return renderVaultLoginPage(opts);
    case 'v3':
      return renderHybridLoginPage(opts);
    default:
      // v1 is the default/base design; unknown values are normalized to it.
      return renderBandPage(opts);
  }
}
