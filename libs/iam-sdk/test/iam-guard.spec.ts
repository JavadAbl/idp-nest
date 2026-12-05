import { Test } from '@nestjs/testing';
import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import 'reflect-metadata';
import { IamGuard } from '../src/iam.guard.js';
import { DenyCacheService } from '../src/deny-cache.service.js';
import { SharedDenyListClient } from '../src/shared-deny-list.client.js';
import { RequireClaim } from '../src/require-claim.decorator.js';
import { hasClaim } from '../src/claims.js';

const ISSUER = 'https://sso.test.local';
const AUDIENCE = 'https://sso.test.local/rs/inventory';

// A fake JWKS endpoint: jose's createRemoteJWKSet fetches on first verify.
let jwksServer!: { url: string; close: () => Promise<void> };

@Controller('products')
@UseGuards(IamGuard)
class ProductsController {
  @Get('list')
  // BARE claim: the guard qualifies it with the guard's namespace option.
  @RequireClaim('products/list', 'View products')
  list() {
    return [{ sku: 'SKU-1' }];
  }

  @Get('whoami')
  whoami() {
    // no @RequireClaim — any valid token passes
    return { ok: true };
  }
}

@Module({ controllers: [ProductsController] })
class AppModule {}

describe('IamGuard (integration: real JWTs, real Nest routing)', () => {
  let app: INestApplication;
  let denyCache: DenyCacheService;
  let reflector: import('@nestjs/core').Reflector;
  let keyPair: Awaited<ReturnType<typeof generateKeyPair>>;
  let kid: string;

  beforeAll(async () => {
    // ES256 keypair + a local JWKS HTTP endpoint.
    keyPair = await generateKeyPair('ES256');
    const publicJwk = await exportJWK(keyPair.publicKey);
    kid = 'test-key-1';
    const jwks = { keys: [{ ...publicJwk, kid, alg: 'ES256', use: 'sig' }] };

    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(jwks));
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;
    jwksServer = { url: `http://127.0.0.1:${port}/jwks`, close: () => new Promise((r) => server.close(() => r(undefined))) };

    // IamGuard's constructor is (denyCache, sharedDenyList, reflector,
    // options) — plain DI-free construction, so the test wires it as a
    // global guard value directly (null = no shared deny-list configured).
    reflector = new (await import('@nestjs/core')).Reflector();
    denyCache = new DenyCacheService();
    const guard = new IamGuard(denyCache, null, reflector, {
      issuer: ISSUER,
      audience: AUDIENCE,
      jwksUrl: jwksServer.url,
      namespace: 'inventory',
    });

    const fixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideGuard(IamGuard)
      .useValue(guard)
      .compile();
    app = fixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await jwksServer.close();
  });

  async function mintToken(claims: { claims?: string[]; sid?: string; expired?: boolean }): Promise<string> {
    const builder = new SignJWT({
      ...(claims.claims ? { claims: claims.claims } : {}),
      ...(claims.sid ? { sid: claims.sid } : {}),
    })
      .setProtectedHeader({ alg: 'ES256', kid })
      .setSubject('user-42')
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(claims.expired ? Math.floor(Date.now() / 1000) - 60 : '30m');
    return builder.sign(keyPair.privateKey);
  }

  it('rejects missing tokens', async () => {
    await request(app.getHttpServer()).get('/products/list').expect(401);
  });

  it('rejects garbage tokens', async () => {
    await request(app.getHttpServer()).get('/products/list').set('authorization', 'Bearer nope').expect(401);
  });

  it('rejects expired tokens', async () => {
    const token = await mintToken({ claims: ['inventory'], expired: true });
    await request(app.getHttpServer()).get('/products/list').set('authorization', `Bearer ${token}`).expect(401);
  });

  it('rejects insufficient claims (403, not 401)', async () => {
    const token = await mintToken({ claims: ['billing.invoices'] });
    const res = await request(app.getHttpServer()).get('/products/list').set('authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
    expect(res.body.message).toContain('inventory.products.list');
  });

  it('accepts a valid token with covering claim; dot-boundary grants work', async () => {
    for (const granted of ['inventory', 'inventory.products', 'inventory.products.list']) {
      const token = await mintToken({ claims: [granted] });
      const res = await request(app.getHttpServer()).get('/products/list').set('authorization', `Bearer ${token}`);
      expect(res.status).toBe(200);
      expect(res.body).toEqual([{ sku: 'SKU-1' }]);
    }
  });

  it('un-decorated route accepts any valid token', async () => {
    const token = await mintToken({});
    await request(app.getHttpServer()).get('/products/whoami').set('authorization', `Bearer ${token}`).expect(200);
  });

  it('revoked sid fails via deny-cache even though the JWT is valid', async () => {
    const token = await mintToken({ claims: ['inventory'], sid: 'sess-revoked-1' });
    // Before revocation: fine.
    await request(app.getHttpServer()).get('/products/list').set('authorization', `Bearer ${token}`).expect(200);
    // The broker event lands in the deny-cache…
    denyCache.onSessionRevoked({ sid: 'sess-revoked-1', sub: 'user-42' });
    // …and the same token is dead instantly (not at exp).
    await request(app.getHttpServer()).get('/products/list').set('authorization', `Bearer ${token}`).expect(401);
  });

  it('opt-in shared deny-list: a sid the IdP wrote to Redis is rejected (hard guarantee)', async () => {
    // The IdP writes iam:denylist:sid:<sid> — simulate with a fake Redis
    // client injected into the guard (SharedDenyListClient accepts an
    // existing connection for exactly this).
    const shared = new Map<string, string>([['iam:denylist:sid:sess-shared-1', '1']]);
    const client = new SharedDenyListClient({
      redis: {
        get: (key: string) => Promise.resolve(shared.get(key) ?? null),
      },
    });
    const guardWithShared = new IamGuard(denyCache, client, reflector, {
      issuer: ISSUER,
      audience: AUDIENCE,
      jwksUrl: jwksServer.url,
      namespace: 'inventory',
    });
    const fixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideGuard(IamGuard)
      .useValue(guardWithShared)
      .compile();
    const appShared = fixture.createNestApplication();
    await appShared.init();
    try {
      // Token with the denied sid — mathematically valid, locally unknown
      // (deny-cache empty): ONLY the shared check kills it.
      const token = await mintToken({ claims: ['inventory'], sid: 'sess-shared-1' });
      await request(appShared.getHttpServer()).get('/products/list').set('authorization', `Bearer ${token}`).expect(401);
      // A clean sid passes the shared layer untouched.
      const clean = await mintToken({ claims: ['inventory'], sid: 'sess-clean-1' });
      await request(appShared.getHttpServer()).get('/products/list').set('authorization', `Bearer ${clean}`).expect(200);
    } finally {
      await appShared.close();
    }
  });

  it('hasClaim still protects against prefix confusion inside the guard path', () => {
    expect(hasClaim(['inventory2'], 'inventory.products.list')).toBe(false);
  });
});
