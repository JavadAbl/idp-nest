import { Controller, Get, NotFoundException, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { BRANDING_ASSETS, BRANDING_ASSET_DIR } from '../branding-assets.js';

/**
 * Brand assets for the SSO login experience (docs/02 step 3). The logo and
 * the Vazirmatn webfont ship inside the build (nest-cli
 * compilerOptions.assets → dist/branding/) so the interaction page works on
 * any replica — and on isolated networks with no external CDN — without an
 * asset store. Routes are excluded from the 'api' prefix in main.ts because
 * the login page references them at the issuer root (/branding/…).
 *
 * The asset dir, file list and cache-busting version live in
 * ../branding-assets.ts, shared with the view that links to these URLs.
 */
@Controller('branding')
export class BrandingController {
  /**
   * Serve a bundled brand asset or 404. Awaited stat first: throwing inside
   * a .then() on a manually-piped response never reaches the exception
   * filter (the socket hangs → gateway timeout, not a 404).
   *
   * Cache-Control is set here, not via @Header(), on purpose. Declarative
   * headers are applied BEFORE the handler body runs, so a throw still shipped
   * `immutable, max-age=31536000` on the 404 — browsers then stored the miss
   * for a year, and the asset stayed broken long after the file was restored
   * (the failure that produced the /branding/* 404s in dev). A miss now sends
   * `no-store`; only a resolved file earns the year-long cache.
   */
  private async asset(key: keyof typeof BRANDING_ASSETS, res: Response): Promise<StreamableFile> {
    const { file, contentType } = BRANDING_ASSETS[key];
    const path = join(BRANDING_ASSET_DIR, file);
    try {
      await stat(path);
    } catch {
      res.setHeader('Cache-Control', 'no-store');
      throw new NotFoundException();
    }
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    // StreamableFile sets Content-Type/Disposition; Nest handles
    // backpressure and stream errors (a dead stream → 500, not a hang).
    return new StreamableFile(createReadStream(path), {
      type: contentType,
      disposition: `inline; filename="${file}"`,
    });
  }

  @Get('logo.png')
  logo(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.asset('logo', res);
  }

  /** Self-hosted Vazirmatn (SIL OFL 1.1, v33.003) — Persian UI text. */
  @Get('Vazirmatn-Regular.woff2')
  vazirRegular(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.asset('vazirRegular', res);
  }

  @Get('Vazirmatn-Bold.woff2')
  vazirBold(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.asset('vazirBold', res);
  }

  /** Progressive enhancement for the login page (vault hover speed-up). */
  @Get('login-page.js')
  loginPageScript(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.asset('loginPageScript', res);
  }

  /** Progressive enhancement for the all-apps logout page (auto-submit). */
  @Get('logout-page.js')
  logoutPageScript(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return this.asset('logoutPageScript', res);
  }
}
