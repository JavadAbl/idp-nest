import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { SvcModule } from '#modules/svc/svc.module.js';

/**
 * Two swagger variants, two audiences (docs/06):
 *
 * 1. PUBLIC — GET /docs. Only the service-facing /svc API: what a
 *    registered client needs to integrate (Basic auth, its read routes and
 *    the trusted write route). Nothing admin-ish is visible here, so
 *    publishing this URL to client developers leaks no console surface.
 *
 * 2. PASSWORD-PROTECTED — GET /admin/docs. The complete API (admin console
 *    + svc), for the platform team only. Protected by HTTP Basic against
 *    DOCS_USERNAME/DOCS_PASSWORD (env; dev defaults below) — the browser
 *    prompts natively, no session machinery to keep alive or revoke.
 *
 * Both are served by the SAME app instance; /docs mounts the public variant
 * with includeNames('svc'), /admin/docs the full one. OpenAPI JSON lives at
 * /docs-json and /admin/docs-json for codegen pipelines.
 *
 * The PUBLIC variant is mounted in every environment: it is the client-facing
 * service API reference promised by docs/14 and linked from the skills docs,
 * and its document contains only the svc surface. The complete /admin/docs
 * variant stays dev/staging-only (the same isProd() gate the old single
 * swagger had): it would be a production footgun even behind Basic — prod
 * teams should generate clients from the committed JSON, not a live UI.
 */
const DEV_DOCS_USERNAME = 'docs';
const DEV_DOCS_PASSWORD = 'docs-password';

export function mountSwagger(app: INestApplication, opts: { isProd: boolean }): void {
  // ── public: the /svc API only (all environments) ─────────
  const publicConfig = new DocumentBuilder()
    .setTitle('idp-nest Service API')
    .setDescription(
      'The service-facing REST surface for registered clients. ' +
        'Authenticate with HTTP Basic `clientId:clientSecret`. ' +
        'Read routes (related users, catalog, user claims) are open to every registered client; ' +
        'the claims WRITE route is available to TRUSTED clients only — trust is granted in the admin console.',
    )
    .setVersion('1.0')
    .addTag('svc')
    .addBasicAuth()
    .build();
  const publicDoc = () => SwaggerModule.createDocument(app, publicConfig, { include: [SvcModule] });
  SwaggerModule.setup('docs', app, publicDoc);

  // The complete API (admin console + svc) is dev/staging-only. The public
  // /docs variant above stays available in production.
  if (opts.isProd) return;

  // ── protected: everything (admin console + svc) ───────────
  const adminConfig = new DocumentBuilder()
    .setTitle('idp-nest Complete API')
    .setDescription(
      'The full API surface: admin console (users, namespaces, claims, catalog, clients, scopes, sessions, security, AD) ' +
        'plus the service-facing /svc API. Platform team only — behind HTTP Basic.',
    )
    .setVersion('1.0')
    .addTag('Users')
    .addTag('Claims')
    .addTag('Clients')
    .addTag('Scopes')
    .addTag('Sessions')
    .addTag('Security')
    .addTag('svc')
    .addBearerAuth()
    .addBasicAuth()
    .build();
  const adminDoc = () => SwaggerModule.createDocument(app, adminConfig);
  const adminPath = '/admin/docs';

  const username = process.env.DOCS_USERNAME ?? DEV_DOCS_USERNAME;
  const password = process.env.DOCS_PASSWORD ?? DEV_DOCS_PASSWORD;

  // Wire Basic auth in FRONT of the UI + JSON routes. Registered on the
  // raw express instance so it runs before Nest's router — the swagger
  // mount itself stays untouched. NB: express `use(path)` matches on path
  // SEGMENT boundaries, so it covers /admin/docs and /admin/docs/… but NOT
  // /admin/docs-json (a sibling, not a child). Both variants are guarded
  // by listing them explicitly.
  const expressApp = app.getHttpAdapter().getInstance();
  const guardedPaths = [adminPath, `${adminPath}-json`];
  const basicGate = (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !/^Basic /i.test(header)) {
      unauthorized(res);
      return;
    }
    let user = '';
    let pass = '';
    try {
      const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      user = sep === -1 ? '' : decoded.slice(0, sep);
      pass = sep === -1 ? '' : decoded.slice(sep + 1);
    } catch {
      unauthorized(res);
      return;
    }
    if (!same(user, username) || !same(pass, password)) {
      unauthorized(res);
      return;
    }
    next();
  };
  for (const guarded of guardedPaths) {
    expressApp.use(guarded, basicGate);
  }

  SwaggerModule.setup(adminPath, app, adminDoc);
}

function unauthorized(res: Response): void {
  res
    .setHeader('WWW-Authenticate', 'Basic realm="idp-nest admin docs", charset="UTF-8"')
    .status(401)
    .send('admin docs require HTTP Basic authentication');
}

/** Constant-time compare (lengths are public — the secret isn't). */
function same(a: string, b: string): boolean {
  const da = Buffer.from(a);
  const db = Buffer.from(b);
  if (da.length !== db.length) {
    timingSafeEqual(da, da);
    return false;
  }
  return timingSafeEqual(da, db);
}
