import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ExpressAdapter, NestExpressApplication } from '@nestjs/platform-express';
import { ConfigService } from '@nestjs/config';
import compression from 'compression';
import helmet from 'helmet';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Logger as PinoLogger } from 'nestjs-pino';
import { i18nValidationErrorFactory } from 'nestjs-i18n';
import chalk from 'chalk';
import type { Provider } from 'oidc-provider';
import { AppConfigs, isDev, isProd } from '#common/config/configs/app.config.js';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Configs } from '#common/config/config.type.js';
import { OIDC_PROVIDER } from '#common/libs/oidc/oidc.module.js';
import { mountOidcProvider } from '#common/libs/oidc/mount-oidc-provider.js';
import { OidcUserinfoService } from '#modules/identity/services/oidc-userinfo.service.js';

const logger = new Logger('Bootstrap');

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, new ExpressAdapter(), {
    bufferLogs: true,
  });

  app.useLogger(app.get(PinoLogger));
  app.set('query parser', 'extended');

  const configService = app.get(ConfigService<Configs, true>);
  const provider = app.get<Provider>(OIDC_PROVIDER);

  // =========================================================
  // configure swagger (admin API only — the OIDC endpoints have
  // their own discovery document at /oidc/.well-known/openid-configuration)
  // =========================================================
  if (!isProd()) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('idp-nest Admin API')
      .setDescription('Central SSO IdP — admin surface (users, claims, sessions)')
      .setVersion('1.0')
      .addTag('Users')
      .addTag('Claims')
      .addTag('Sessions')
      .build();

    const documentFactory = () => SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api', app, documentFactory);
  }

  // ======================================================
  // security and middlewares
  // ======================================================

  app.enable('trust proxy');
  app.set('etag', 'strong');

  if (!isProd()) {
    app.use(compression());
    app.use(
      helmet({
        contentSecurityPolicy: {
          // Helmet defaults to `form-action 'self'`, and CSP enforces
          // form-action on EVERY redirect of a form submission — not just the
          // form's action URL. The login form POSTs to /interaction/:uid
          // (self, fine), which 303s to /oidc/auth/:uid (self, fine), which
          // 303s to the CLIENT's redirect_uri — a different origin. Browsers
          // block that last hop and silently leave the user on the login
          // page, while the IdP has already issued the code. This broke every
          // browser-driven login (hr-portal, admin-web SSO) while curl/node
          // clients — which ignore CSP — passed.
          //
          // Dropping the directive is safe here: the destinations a form
          // submission can reach are constrained by the per-client
          // redirect_uri allow-list in the OidcClient registry (exact-match
          // validated by oidc-provider), not by CSP.
          directives: { 'form-action': null },
        },
      }),
    );
  }

  // ======================================================
  // oidc-provider mount (Koa app → Express bridge, docs/02, docs/07)
  //
  // `provider.callback()` returns a Node (req, res) handler, mounted BEFORE
  // the Nest router and on its own /oidc prefix, so the interaction cookie
  // paths (path-scoped to the interactions.url destination) resolve inside
  // the provider's own URL space. The helper also serves the issuer-root
  // discovery document (`/.well-known/openid-configuration`) — standard OIDC
  // libraries derive discovery from the issuer, not from /oidc — see
  // mount-oidc-provider.ts.
  // ======================================================
  mountOidcProvider(
    app,
    provider,
    (entry) => {
      // Ground truth for protocol traffic: the provider is mounted BEFORE the
      // Nest router (and its pino middleware), so /oidc requests — authorize,
      // resume, token, jwks — never reach the request logger. Without this,
      // a login that dies between the form POST and the client's callback
      // leaves no trace anywhere. Dev only: prod keeps the noise out.
      if (!isDev()) return;
      logger.log(
        `${entry.method} ${entry.url} -> ${entry.status}` +
          `${entry.location ? ` location=${entry.location}` : ''} (${entry.durationMs}ms)`,
      );
    },
    // /oidc/me: the provider's built-in userinfo rejects every token this IdP
    // issues (they all carry an `aud`), while discovery still advertises the
    // endpoint. See OidcUserinfoService.
    { userinfo: app.get(OidcUserinfoService).handle },
  );

  // Browser admin console (apps/admin-web): dev default is Vite's port.
  // Prod origins come comma-separated via ADMIN_WEB_ORIGIN.
  const webOrigins = (process.env.ADMIN_WEB_ORIGIN ?? 'http://localhost:5173')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  app.enableCors({ origin: webOrigins, credentials: true });

  // =====================================================
  // configure global pipes, filters, interceptors
  // =====================================================
  const globalPrefix = 'api';
  app.setGlobalPrefix(globalPrefix, {
    // Login interaction routes live at /interaction/:uid — exactly where the
    // interactions.url points and where the interaction cookie is path-scoped.
    // Branding assets (the login page's logo) are root-level too — the page
    // references them relative to the issuer origin, not under /api.
    // Admin controllers stay under /api.
    exclude: ['interaction/:uid', 'interaction/:uid/password', 'branding/logo.png', 'branding/Vazirmatn-Regular.woff2', 'branding/Vazirmatn-Bold.woff2'],
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidUnknownValues: false,
      validateCustomDecorators: true,
      enableDebugMessages: isDev(),
      exceptionFactory: i18nValidationErrorFactory,
    }),
  );

  // =========================================================
  // configure shutdown hooks
  // =========================================================

  app.enableShutdownHooks();

  process.on('SIGINT', async () => {
    await gracefulShutdown(app, 'SIGINT');
  });

  process.on('SIGTERM', async () => {
    await gracefulShutdown(app, 'SIGTERM');
  });

  const port = configService.get<AppConfigs>('app').port;

  await app.listen(port);

  const appUrl = `http://localhost:${port}`;

  logger.log(`==========================================================`);
  logger.log(`🚀 IdP is running on: ${chalk.green(appUrl)}`);
  logger.log(`🔑 OIDC discovery:    ${chalk.green(`${appUrl}/oidc/.well-known/openid-configuration`)}`);
  logger.log(`🔐 Login page:        ${chalk.green(`${appUrl}/interaction/:uid`)}`);
  logger.log(`==========================================================`);

  if (!isProd()) {
    const swaggerUrl = `${appUrl}/api`;
    logger.log(`==========================================================`);
    logger.log(`📑 Swagger (admin) is running on: ${chalk.green(swaggerUrl)}`);
  }

  async function gracefulShutdown(app: INestApplication, code: string) {
    setTimeout(() => process.exit(1), 5000);
    logger.verbose(`Signal received with code ${code} ⚡.`);
    logger.log('❗Closing http server with grace.');

    try {
      await app.close();
      logger.log('✅ Http server closed.');
      process.exit(0);
    } catch (error: any) {
      logger.error(`❌ Http server closed with error: ${error}`);
      process.exit(1);
    }
  }
}

try {
  (async () => bootstrap())();
} catch (error) {
  logger.error(error);
}
