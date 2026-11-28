import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module.js';
import { hasClaim, isValidClaimKey, parseClaimKey } from '#common/utils/claims.js';

describe('IdP (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    // Mirror main.ts: the admin API lives under the global 'api' prefix.
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('admin API is reachable (users list)', () => {
    return request(app.getHttpServer()).get('/api/Users').expect(200);
  });

  it('claims catalog tree is served', () => {
    return request(app.getHttpServer())
      .get('/api/claims/catalog')
      .expect(200)
      .expect((res) => {
        const services = res.body as Array<{ service: string }>;
        expect(services.some((s) => s.service === 'inventory')).toBe(true);
      });
  });

  it('sessions admin endpoint is reachable', () => {
    return request(app.getHttpServer()).get('/api/sessions').expect(200);
  });

  it('unit: hasClaim matches on dot boundaries only', () => {
    expect(hasClaim(['inventory'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory.products.delete'], 'inventory.products.delete')).toBe(true);
    expect(hasClaim(['inventory2'], 'inventory.products.delete')).toBe(false); // NOT startsWith
    expect(hasClaim(['inventoryold'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim(['billing.invoices'], 'inventory.products.delete')).toBe(false);
    expect(hasClaim([], 'inventory.products.delete')).toBe(false);
  });

  it('unit: claim key validation', () => {
    expect(isValidClaimKey('inventory.products.delete')).toBe(true);
    expect(isValidClaimKey('inventory')).toBe(false); // must be 2–3 segments
    expect(isValidClaimKey('inventory.products.delete.extra')).toBe(false); // max 3 segments
    expect(parseClaimKey('inventory.products.delete')).toEqual({
      service: 'inventory',
      controller: 'products',
      action: 'delete',
    });
  });
});
