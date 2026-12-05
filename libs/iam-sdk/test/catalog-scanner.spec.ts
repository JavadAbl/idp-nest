import { describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { Reflector } from '@nestjs/core';
import { SetMetadata } from '@nestjs/common';
import 'reflect-metadata';
import { CatalogScannerService } from '../src/broker/catalog-scanner.service.js';
import { MemoryBrokerDriver } from '../src/broker/memory.driver.js';
import { IamBrokerService } from '../src/broker/broker.service.js';
import { DenyCacheService } from '../src/deny-cache.service.js';
import { REQUIRE_CLAIM_META } from '../src/require-claim.decorator.js';

/**
 * The scanner reads metadata the way @RequireClaim writes it — simulate the
 * decorator with SetMetadata on plain handlers, register them on a real
 * Express app, boot a real HTTP server, and extract.
 *
 * Claims are BARE here (`controller/action`): the client does not know its
 * namespace. The IdP prefixes them from the verified client row.
 */
const requireClaim = (claim: string, title?: string) =>
  SetMetadata(REQUIRE_CLAIM_META, { claim, title });

function bootApp(): Promise<{ server: Server; close: () => Promise<void> }> {
  const app = express();
  const list = (req: unknown, res: { json: (v: unknown) => void }) => res.json([]);
  const del = (req: unknown, res: { sendStatus: (n: number) => void }) => res.sendStatus(204);
  const publicRoute = (req: unknown, res: { json: (v: unknown) => void }) => res.json({ ok: true });
  requireClaim('products/list', 'View products')(list);
  requireClaim('products/delete', 'Delete product')(del);
  // publicRoute: NO decorator — must not appear in the catalog.
  app.get('/api/products', list);
  app.delete('/api/products/:id', del);
  app.get('/api/health', publicRoute);

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () =>
      resolve({ server, close: () => new Promise((r) => server.close(() => r(undefined))) }),
    );
  });
}

function makeScanner() {
  const driver = new MemoryBrokerDriver();
  const broker = new IamBrokerService(driver, new DenyCacheService(), {
    clientId: 'demo-service',
    serviceKey: 'k',
    idpKey: 'i',
  });
  return new CatalogScannerService(new Reflector(), broker);
}

describe('CatalogScannerService (real Express router stack)', () => {
  it('extracts decorated routes only, deduped to a BARE catalog', async () => {
    const { server, close } = await bootApp();
    try {
      const scanner = makeScanner();
      const routes = scanner.extractRoutes(server);
      expect(routes.map((r) => r.claim).sort()).toEqual(['products/delete', 'products/list']);
      const catalog = scanner.toCatalog();
      expect(catalog).toContainEqual({ claim: 'products/list', title: 'View products' });
      expect(catalog).toContainEqual({ claim: 'products/delete', title: 'Delete product' });
      // undecorated routes never leak in
      expect(catalog.some((c) => c.claim.includes('health'))).toBe(false);
    } finally {
      await close();
    }
  });

  it('publish() derives the same catalog the scan produced (dev driver no-op)', async () => {
    const { server, close } = await bootApp();
    try {
      const scanner = makeScanner();
      scanner.extractRoutes(server);
      await expect(scanner.publish()).resolves.toBeUndefined();
      expect(scanner.toCatalog().length).toBe(2);
    } finally {
      await close();
    }
  });

  it('refuses to publish a namespace-prefixed claim (clients do not own the prefix)', async () => {
    const app = express();
    const handler = (req: unknown, res: { json: (v: unknown) => void }) => res.json([]);
    // Someone forgot the new rule and hardcoded the old full key.
    requireClaim('inventory.products.list', 'View products')(handler);
    app.get('/api/products', handler);
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const scanner = makeScanner();
      scanner.extractRoutes(server);
      // Fail at bootstrap rather than publish something the IdP will reject.
      expect(() => scanner.toCatalog()).toThrow(/controller\/action/);
    } finally {
      await new Promise((r) => server.close(() => r(undefined)));
    }
  });

  it('handles an empty router gracefully', async () => {
    const app = express();
    const server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const scanner = makeScanner();
      expect(scanner.extractRoutes(server)).toEqual([]);
    } finally {
      await new Promise((r) => server.close(() => r(undefined)));
    }
  });
});
