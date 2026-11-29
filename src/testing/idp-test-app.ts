import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, type NestExpressApplication } from '@nestjs/platform-express';
import type { INestApplication } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import { AppModule } from '../app.module.js';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';

/**
 * Boot the IdP exactly the way main.ts does — minus process-level concerns
 * (signals, swagger, logging) — so e2e suites get the REAL route surface:
 * the oidc-provider mount at /oidc and the 'api' prefix with the
 * interaction routes excluded. Used by the root e2e suites (which run on
 * the src module graph); the cross-package demo suite keeps its own dist
 * importer (vite source maps break relative specifiers across packages —
 * docs/10 gotcha #16).
 */
export async function createIdpTestApp(): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    new ExpressAdapter(),
  );

  const provider = app.get<Provider>(OIDC_PROVIDER);

  // oidc-provider mount — same bridge as main.ts: BEFORE the Nest router,
  // on its own /oidc prefix, with the prefix stripped so the provider's
  // default routes and issuer-derived URLs match.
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
