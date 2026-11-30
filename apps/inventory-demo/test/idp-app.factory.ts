/**
 * Boots the compiled IdP app EXACTLY like its main.ts does — the
 * oidc-provider mount, the 'api' prefix with interaction routes excluded —
 * from the demo's test runner. Written here (not imported from the IdP)
 * because vitest transforms TS imports of compiled files via source maps
 * and breaks their relative specifiers; a local module keeps the whole
 * chain on plain Node resolution against the IdP's dist.
 */
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import type { INestApplication } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import { fileURLToPath } from 'node:url';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyApp = INestApplication;

export async function createIdpTestApp(): Promise<INestApplication> {
  // Resolve from THIS file (import.meta.url), not the runner's module base —
  // vitest 3 vs 4 differ on what '../../' means for dynamic imports.
  const here = fileURLToPath(new URL('.', import.meta.url));
  const rootDist = new URL('../../../dist/', import.meta.url).pathname;
  const { AppModule } = await import(`${rootDist}app.module.js`);
  const { OIDC_PROVIDER } = await import(`${rootDist}common/libs/oidc/oidc.module.js`);

  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    new ExpressAdapter(),
  );

  const provider = app.get<Provider>(OIDC_PROVIDER);

  // oidc-provider mount — same bridge as the IdP's main.ts: BEFORE the Nest
  // router, on its own /oidc prefix, with the prefix stripped from req.url
  // so the provider's default routes and issuer-derived URLs match.
  const httpAdapter = app.getHttpAdapter();
  const providerHandler = provider.callback();
  httpAdapter.use('/oidc', (req: any, res: any) => {
    req.url = req.url.replace(/^\/oidc/, '') || '/';
    providerHandler(req, res);
  });

  app.setGlobalPrefix('api', {
    exclude: ['interaction/:uid', 'interaction/:uid/password'],
  });

  return app;
}
