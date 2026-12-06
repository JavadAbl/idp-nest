/**
 * Boots the compiled IdP app EXACTLY like its main.ts does — the
 * oidc-provider mount, the 'api' prefix with interaction routes excluded —
 * from the demo's test runner. Written here (not imported from the IdP)
 * because vitest transforms TS imports of compiled files via source maps
 * and breaks their relative specifiers; a local module keeps the whole
 * chain on plain Node resolution against the IdP's dist.
 */
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import RedisMock from 'ioredis-mock';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyApp = INestApplication;

export async function createIdpTestApp(): Promise<INestApplication> {
  // Resolve through the @idp/idp-api workspace link, not a relative path —
  // the IdP owns its dist/ now (apps/idp-api/dist).
  const { AppModule } = await import('@idp/idp-api/dist/app.module.js');
  const { OIDC_PROVIDER } = await import('@idp/idp-api/dist/common/libs/oidc/oidc.module.js');
  const { IAM_REDIS } = await import('@idp/idp-api/dist/common/infrastructure/redis/redis.module.js');

  // Redis is a hard dependency, so the suite supplies the connection. The
  // compiled module's token is the same string the app injects, and the mock
  // satisfies the command surface the IdP actually uses.
  const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(IAM_REDIS)
    .useValue(new RedisMock())
    .compile();

  const app = moduleFixture.createNestApplication();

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
