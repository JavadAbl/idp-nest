import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createIdpTestApp } from './support/idp-test-app.js';

/**
 * Public skills surface (GET /api/skills): the rendered documentation site
 * for browsers and the raw markdown file for agents share one URL space,
 * separated by content negotiation. No auth, like /docs and /api/health.
 */
describe('Skills docs API (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createIdpTestApp();
    await app.init();
  }, 90_000);

  afterAll(async () => {
    await app?.close();
  });

  it('GET /api/skills as a browser returns the HTML documentation index', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/skills')
      .set('accept', 'text/html')
      .expect(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('<!doctype html>');
    expect(res.text).toContain('IdP Client Skills');
    expect(res.text).toContain('href="/api/skills/idp-client"');
  });

  it('GET /api/skills as an agent (JSON accept or ?format=json) returns the registry', async () => {
    const viaAccept = await request(app.getHttpServer())
      .get('/api/skills')
      .set('accept', 'application/json')
      .expect(200);
    expect(viaAccept.body.skills.map((s: { name: string }) => s.name)).toEqual(
      expect.arrayContaining(['idp-auth', 'idp-client', 'idp-svc-api']),
    );

    const viaQuery = await request(app.getHttpServer()).get('/api/skills?format=json').expect(200);
    expect(viaQuery.body.skills).toHaveLength(viaAccept.body.skills.length);
  });

  it('GET /api/skills/:name returns raw markdown by default, HTML for a browser', async () => {
    const raw = await request(app.getHttpServer())
      .get('/api/skills/idp-client')
      .set('accept', 'text/markdown')
      .expect(200);
    expect(raw.headers['content-type']).toContain('text/markdown');
    expect(raw.text).toContain('name: idp-client');

    const page = await request(app.getHttpServer())
      .get('/api/skills/idp-client')
      .set('accept', 'text/html')
      .expect(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.text).toContain('<article class="article">');
    expect(page.text).toContain('class="nav-item active" href="/api/skills/idp-client"');
    expect(page.text).toContain('href="/api/skills/idp-client.md"');

    const htmlByQuery = await request(app.getHttpServer())
      .get('/api/skills/idp-client?format=html')
      .expect(200);
    expect(htmlByQuery.headers['content-type']).toContain('text/html');
  });

  it('the .md suffix always returns the raw file, even for a browser Accept header', async () => {
    const md = await request(app.getHttpServer())
      .get('/api/skills/idp-client.md')
      .set('accept', 'text/html,application/xhtml+xml')
      .expect(200);
    expect(md.headers['content-type']).toContain('text/markdown');
    expect(md.text).toContain('# Skill: idp-client');
  });

  it('unknown skills and traversal attempts are 404', async () => {
    await request(app.getHttpServer()).get('/api/skills/nope').expect(404);
    await request(app.getHttpServer()).get('/api/skills/..%2F..%2Fpackage.json').expect(404);
    await request(app.getHttpServer()).get('/api/skills/idp-client/references/../../package.json').expect(404);
  });
});
