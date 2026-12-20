/**
 * Token settings e2e (admin console → Tokens):
 *   1. GET /api/tokens/settings serves the env boot defaults before any save
 *   2. PUT rejects below-minimum values (DTO mirrors the Joi boot schema)
 *   3. PUT persists an override AND the next issued token CARRIES it —
 *      the whole point of the feature: the provider is built once at boot,
 *      so TTLs must be live (function form) for console edits to apply
 *      without a restart
 *   4. reset drops the overrides → env defaults again
 *   5. writes are audited to the security trail
 *
 * Flow 3 does a full authorization-code login (PKCE) exactly like phase4's
 * interactionLogin, decodes the access JWT's exp-iat, and checks the Redis
 * TTL of the issued refresh token (oidc:RefreshToken:<jti>).
 */
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { ValidationPipe } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { decodeJwt } from 'jose';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import 'reflect-metadata';
import { createIdpTestApp } from './support/idp-test-app.js';
import { ensureFixtureNamespaces } from './support/fixture-namespaces.js';
import { ensureFixtureClients, SALES_CLIENT } from './support/fixture-clients.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { TokenSettingsService } from '#modules/security/services/token-settings.service.js';
import { hashPassword } from '#common/utils/password.js';
import RedisMock from 'ioredis-mock';

const REDIRECT = SALES_CLIENT.redirect;
const RESOURCE = SALES_CLIENT.resource;
const ADMIN_PASSWORD = process.env.IDP_ADMIN_PASSWORD ?? 'admin';
const LOGIN_USER = 'token-settings-e2e';
const LOGIN_PASS = 'token-settings-pass-123';

/** Deterministic PKCE pair (same scheme as phase4). */
function pkcePair(): { verifier: string; challenge: string } {
  const verifier = 'ttl-e2e-verifier-0123456789abcdefghijklmnopqrstuvwxyz0123456789';
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

describe('Token settings (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaProvider;
  let adminToken: string;
  let redis: RedisMock;

  beforeAll(async () => {
    app = await createIdpTestApp();
    // Mirror main.ts: the global ValidationPipe is what makes the DTO's
    // minimums a 400 instead of reaching the service's defensive checks.
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    prisma = app.get(PrismaProvider);
    // The mocked Redis the adapters share — read-side proof of RT TTLs.
    const { IAM_REDIS } = await import('#common/infrastructure/redis/redis.contract.js');
    redis = app.get(IAM_REDIS, { strict: false }) as unknown as RedisMock;

    // Clean slate: no AppSetting rows from a previous run.
    await prisma.appSetting.deleteMany({ where: { key: { startsWith: 'token.ttl.' } } });

    const res = await request(app.getHttpServer())
      .post('/api/auth/admin-token')
      .send({ username: 'admin', password: ADMIN_PASSWORD });
    adminToken = res.body.token as string;

    await prisma.user.upsert({
      where: { username: LOGIN_USER },
      update: {},
      create: {
        source: 'local',
        username: LOGIN_USER,
        displayName: 'Token Settings E2E',
        status: 'active',
        localCredential: { create: { passwordHash: await hashPassword(LOGIN_PASS) } },
      },
    });
    // Namespace login gate (docs/06): logins here are against the sales
    // fixture client.
    await ensureFixtureClients(prisma);
    await ensureFixtureNamespaces(prisma, LOGIN_USER, [SALES_CLIENT.namespace]);
  }, 90_000);

  afterAll(async () => {
    // Leave the DB as found: overrides from THIS suite must not leak into
    // sibling suites (shared IdP database).
    await prisma?.appSetting.deleteMany({ where: { key: { startsWith: 'token.ttl.' } } });
    await app?.close();
  });

  /** Full interaction login → { access_token, refresh_token }. Mirrors
   *  phase4's helper: authorize → login form → resume → code → token. */
  async function issueTokens(): Promise<{ access_token: string; refresh_token?: string }> {
    const { challenge, verifier } = pkcePair();
    const agent = request.agent(app.getHttpServer());
    const auth = await agent.get(
      `/oidc/auth?client_id=${SALES_CLIENT.clientId}&response_type=code&scope=${encodeURIComponent('openid offline_access')}` +
        `&prompt=consent&redirect_uri=${encodeURIComponent(REDIRECT)}&resource=${encodeURIComponent(RESOURCE)}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&state=t&nonce=tn`,
    );
    expect(auth.status).toBe(303);
    const interactionUrl = new URL(auth.headers.location!, 'http://localhost:3000');
    await agent.get(interactionUrl.pathname + interactionUrl.search);
    const submit = await agent
      .post(interactionUrl.pathname + interactionUrl.search)
      .send({ username: LOGIN_USER, password: LOGIN_PASS });
    expect(submit.status).toBe(303);
    const resumeUrl = new URL(submit.headers.location!);
    const resume = await agent.get(resumeUrl.pathname + resumeUrl.search);
    expect(resume.status).toBe(303);
    const code = new URL(resume.headers.location!, REDIRECT).searchParams.get('code');
    expect(code).toBeTruthy();

    const basic = Buffer.from(`${SALES_CLIENT.clientId}:${SALES_CLIENT.clientSecret}`).toString('base64');
    const token = await request(app.getHttpServer())
      .post('/oidc/token')
      .set('authorization', `Basic ${basic}`)
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: code!,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      });
    expect(token.status).toBe(200);
    return token.body as { access_token: string; refresh_token?: string };
  }

  it('serves env boot defaults before any override', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/tokens/settings')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(res.body.source).toBe('env');
    expect(res.body.accessTtl).toBe(600);
    expect(res.body.refreshTtl).toBe(14 * 24 * 3600);
    expect(res.body.sessionTtl).toBe(7 * 24 * 3600);
  });

  it('requires the admin token', async () => {
    await request(app.getHttpServer()).get('/api/tokens/settings').expect(401);
    await request(app.getHttpServer())
      .put('/api/tokens/settings')
      .send({ accessTtl: 300 })
      .expect(401);
  });

  it('rejects below-minimum values (DTO mirrors the boot schema)', async () => {
    await request(app.getHttpServer())
      .put('/api/tokens/settings')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ accessTtl: 30 }) // < 60
      .expect(400);
    await request(app.getHttpServer())
      .put('/api/tokens/settings')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ refreshTtl: 60 }) // < 3600
      .expect(400);
  });

  it('a saved override reaches the NEXT issued access and refresh token without a restart', async () => {
    // Env default access TTL is 600s — set a distinctive override.
    const put = await request(app.getHttpServer())
      .put('/api/tokens/settings')
      .set('authorization', `Bearer ${adminToken}`)
      .send({ accessTtl: 900, refreshTtl: 3600 * 24 })
      .expect(200);
    expect(put.body.source).toBe('db');
    expect(put.body.accessTtl).toBe(900);

    // The service cache: the writer invalidates locally, but be robust —
    // the ttl functions read the LIVE value per issuance.
    const settings = app.get(TokenSettingsService);
    const effective = await settings.get();
    expect(effective.accessTtl).toBe(900);

    const tokens = await issueTokens();

    // Access JWT: exp - iat must equal the override (900), not the boot 600.
    const claims = decodeJwt(tokens.access_token) as { exp: number; iat: number; jti?: string };
    expect(claims.exp - claims.iat).toBe(900);

    // Refresh token: opaque handle; its Redis row carries the TTL. Find the
    // key by scanning for RefreshToken entries created after the save.
    const keys = await redis.keys('oidc:RefreshToken:*');
    expect(keys.length).toBeGreaterThan(0);
    const ttls = await Promise.all(keys.map((k: string) => redis.pttl(k)));
    // All RT rows in the mock are from this suite's issuance (fresh
    // RedisMock per boot); each must be ~24h (23h59m..24h01m).
    for (const ttl of ttls) {
      const seconds = (ttl as number) / 1000;
      expect(seconds).toBeGreaterThan(3600 * 24 - 60);
      expect(seconds).toBeLessThanOrEqual(3600 * 24);
    }
  }, 120_000);

  it('reset returns to env defaults', async () => {
    await request(app.getHttpServer())
      .post('/api/tokens/settings/reset')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(204);

    const res = await request(app.getHttpServer())
      .get('/api/tokens/settings')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(res.body.source).toBe('env');
    expect(res.body.accessTtl).toBe(600);

    // And the next token carries the ENV value again.
    const tokens = await issueTokens();
    const claims = decodeJwt(tokens.access_token) as { exp: number; iat: number };
    expect(claims.exp - claims.iat).toBe(600);
  }, 120_000);

  it('writes are audited to the security trail', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/security/events?limit=50')
      .set('authorization', `Bearer ${adminToken}`)
      .expect(200);
    const types = (res.body as Array<{ type: string }>).map((e) => e.type);
    expect(types).toContain('token_settings_updated');
    expect(types).toContain('token_settings_reset');
  });
});
