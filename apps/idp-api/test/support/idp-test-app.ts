import { Test, type TestingModuleBuilder } from '@nestjs/testing';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import type { Provider } from 'oidc-provider';
import RedisMock from 'ioredis-mock';
import { AppModule } from '../../src/app.module.js';
import type { RedisLike } from '#common/infrastructure/redis/redis.contract.js';
import { IAM_REDIS } from '#common/infrastructure/redis/redis.contract.js';
import { MemoryBrokerDriver } from '#common/infrastructure/broker/memory-broker.driver.js';
import { BrokerDriverToken } from '#common/infrastructure/broker/broker.driver.js';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { mountOidcProvider } from '#common/libs/oidc/mount-oidc-provider.js';
import { OidcUserinfoService } from '#modules/identity/services/oidc-userinfo.service.js';
import { mountSwagger } from '#common/docs/mount-swagger.js';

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
 * The suites' broker is the in-memory driver, not RabbitMQ. A developer's
 * .env may set BROKER_URL (compose.dev.yml runs a real RabbitMQ), which would
 * make the app pick AmqpBrokerDriver and leave test seams such as
 * MemoryBrokerDriver.inject unavailable. Same idea as withTestRedis: the real
 * pipeline (signing, verification, consumers) runs in-process, only the
 * transport is local.
 */
export function withTestBroker(builder: TestingModuleBuilder): TestingModuleBuilder {
  return builder.overrideProvider(BrokerDriverToken).useValue(new MemoryBrokerDriver());
}

/**
 * Mirror main.ts: query/body DTOs (e.g. GetManyQuery's numeric page/pageSize
 * coercion) only behave like production with the global ValidationPipe.
 * Exported for suites that boot the app manually instead of createIdpTestApp.
 */
export function useTestPipes(app: INestApplication): void {
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
}

/**
 * Attach the oidc-provider exactly the way main.ts does — the SAME helper, so
 * the suites exercise the real mount (including the issuer-root discovery
 * alias) rather than a lookalike — then set the 'api' prefix with the
 * interaction routes excluded.
 */
export function mountIdpRoutes(app: INestApplication): void {
  const provider = app.get<Provider>(OIDC_PROVIDER);
  const userinfo = app.get(OidcUserinfoService);
  mountOidcProvider(app, provider, undefined, { userinfo: userinfo.handle });

  app.setGlobalPrefix('api', {
    exclude: [
      'interaction/:uid',
      'branding/logo.png',
      'branding/Vazirmatn-Regular.woff2',
      'branding/Vazirmatn-Bold.woff2',
      'branding/login-page.js',
      'branding/logout-page.js',
    ],
  });
}

/**
 * Boot the IdP exactly like main.ts minus process-level concerns: mocked
 * Redis, real /oidc mount, 'api' prefix. `extra` lets a suite add its own
 * provider overrides (e.g. stubbing the directory).
 */
export async function createIdpTestApp(
  extra?: (builder: TestingModuleBuilder) => TestingModuleBuilder,
  opts?: { swaggerIsProd?: boolean },
): Promise<INestApplication> {
  const builder = withTestBroker(withTestRedis(Test.createTestingModule({ imports: [AppModule] })));
  const moduleFixture = await (extra ? extra(builder) : builder).compile();

  const app = moduleFixture.createNestApplication();
  mountIdpRoutes(app);
  useTestPipes(app);
  // Same swagger variants as main.ts: the /docs + /admin/docs suites must
  // exercise the REAL mounts, not a lookalike.
  mountSwagger(app, { isProd: opts?.swaggerIsProd ?? process.env.NODE_ENV === 'production' });
  return app;
}
