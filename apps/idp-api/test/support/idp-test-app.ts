import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import RedisMock from 'ioredis-mock';
import { AppModule } from '../../src/app.module.js';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';
import { IAM_REDIS } from '#common/infrastructure/redis/redis.contract.js';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';

/**
 * Test bootstrap shared by the e2e suites.
 *
 * Redis is a hard dependency of the IdP, so the suites must supply one. They
 * inject ioredis-mock over the IAM_REDIS token instead of requiring a
 * server: the real Redis code paths run unchanged (adapter, throttle
 * counters, deny-list, the AD-sync lock), only the socket is fake.
 *
 * This override exists in TESTS ONLY. There is no environment variable that
 * re-introduces an in-memory fallback in the application itself.
 */
export function withTestRedis(builder: TestingModuleBuilder): TestingModuleBuilder {
  return builder.overrideProvider(IAM_REDIS).useValue(new RedisMock() as unknown as RedisLike);
}

/**
 * Attach the oidc-provider the way main.ts does — mounted at /oidc BEFORE
 * the Nest router with the prefix stripped — then set the 'api' prefix with
 * the interaction routes excluded.
 */
export function mountIdpRoutes(app: INestApplication): void {
  const provider = app.get<Provider>(OIDC_PROVIDER);
  const httpAdapter = app.getHttpAdapter();
  const providerHandler = provider.callback();
  httpAdapter.use('/oidc', (req: any, res: any) => {
    req.url = req.url.replace(/^\/oidc/, '') || '/';
    providerHandler(req, res);
  });

  app.setGlobalPrefix('api', {
    exclude: ['interaction/:uid', 'interaction/:uid/password'],
  });
}

/**
 * Boot the IdP exactly like main.ts minus process-level concerns: mocked
 * Redis, real /oidc mount, 'api' prefix. `extra` lets a suite add its own
 * provider overrides (e.g. stubbing the directory).
 */
export async function createIdpTestApp(
  extra?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
): Promise<INestApplication> {
  const builder = withTestRedis(Test.createTestingModule({ imports: [AppModule] }));
  const moduleFixture = await (extra ? extra(builder) : builder).compile();

  const app = moduleFixture.createNestApplication();
  mountIdpRoutes(app);
  return app;
}
