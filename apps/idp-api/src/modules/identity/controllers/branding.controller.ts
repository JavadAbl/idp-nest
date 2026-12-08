import { Controller, Get, Header, NotFoundException, StreamableFile } from '@nestjs/common';
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/**
 * Brand assets for the SSO login experience (docs/02 step 3). The logo and
 * the Vazirmatn webfont ship inside the build (nest-cli
 * compilerOptions.assets → dist/branding/) so the interaction page works on
 * any replica — and on isolated networks with no external CDN — without an
 * asset store. Routes are excluded from the 'api' prefix in main.ts because
 * the login page references them at the issuer root (/branding/…).
 */
@Controller('branding')
export class BrandingController {
  /**
   * The branding/ asset dir sits next to the compilation root, NOT next to
   * this file: src/branding in dev (tsx), dist/branding in prod. Walk up from
   * this module until a directory containing branding/atie-logo.png is found,
   * so both layouts (and any future nesting) resolve without config.
   */
  private readonly assetDir: string = BrandingController.findAssetDir(dirname(fileURLToPath(import.meta.url)));

  private static findAssetDir(from: string): string {
    let dir = from;
    for (let i = 0; i < 6; i++) {
      const candidate = join(dir, 'branding');
      if (existsSync(join(candidate, 'atie-logo.png'))) return candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    // fall back to the expected-in-prod location; asset() will 404 cleanly
    return join(from, 'branding');
  }

  /** Serve a bundled brand asset or 404. Awaited stat first: throwing inside
   *  a .then() on a manually-piped response never reaches the exception
   *  filter (the socket hangs → gateway timeout, not a 404). */
  private async asset(name: string, contentType: string): Promise<StreamableFile> {
    const file = join(this.assetDir, name);
    try {
      await stat(file);
    } catch {
      throw new NotFoundException();
    }
    // StreamableFile sets Content-Type/Disposition; Nest handles
    // backpressure and stream errors (a dead stream → 500, not a hang).
    return new StreamableFile(createReadStream(file), {
      type: contentType,
      disposition: `inline; filename="${name}"`,
    });
  }

  @Get('logo.png')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  logo(): Promise<StreamableFile> {
    return this.asset('atie-logo.png', 'image/png');
  }

  /** Self-hosted Vazirmatn (SIL OFL 1.1, v33.003) — Persian UI text. */
  @Get('Vazirmatn-Regular.woff2')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  vazirRegular(): Promise<StreamableFile> {
    return this.asset('Vazirmatn-Regular.woff2', 'font/woff2');
  }

  @Get('Vazirmatn-Bold.woff2')
  @Header('Cache-Control', 'public, max-age=31536000, immutable')
  vazirBold(): Promise<StreamableFile> {
    return this.asset('Vazirmatn-Bold.woff2', 'font/woff2');
  }
}
