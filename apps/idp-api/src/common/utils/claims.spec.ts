import { describe, expect, it } from 'vitest';
import { reduceClaims, type ClaimCatalogLeaf } from './claims.js';

const leaf = (key: string): ClaimCatalogLeaf => {
  const [service, controller, action] = key.split('.');
  return { service: service!, controller: controller!, action: action! };
};

const CATALOG: ClaimCatalogLeaf[] = [
  'testclient.demo.create',
  'testclient.demo.delete',
  'testclient.demo.read',
  'testclient.demo.update',
  'testclient.billing.list',
  'testclient.billing.get',
  'other.dashboard.view',
  'other.dashboard.edit',
].map((k) => leaf(k));

const DEMO_ALL = [
  'testclient.demo.create',
  'testclient.demo.delete',
  'testclient.demo.read',
  'testclient.demo.update',
];

describe('reduceClaims', () => {
  it('keeps a single leaf untouched', () => {
    expect(reduceClaims(['testclient.demo.create'], CATALOG)).toEqual(['testclient.demo.create']);
  });

  it('collapses all approved actions of a controller into the controller key', () => {
    expect(reduceClaims(DEMO_ALL, CATALOG)).toEqual(['testclient.demo']);
  });

  it('stays individual when one action of the controller is missing', () => {
    expect(
      reduceClaims(
        ['testclient.demo.create', 'testclient.demo.delete', 'testclient.demo.read'],
        CATALOG,
      ),
    ).toEqual(['testclient.demo.create', 'testclient.demo.delete', 'testclient.demo.read']);
  });

  it('collapses the whole service when every approved controller is complete', () => {
    expect(
      reduceClaims([...DEMO_ALL, 'testclient.billing.list', 'testclient.billing.get'], CATALOG),
    ).toEqual(['testclient']);
  });

  it('emits controller wildcards for complete controllers plus leaves for the partial rest', () => {
    expect(reduceClaims([...DEMO_ALL, 'testclient.billing.list'], CATALOG)).toEqual([
      'testclient.billing.list',
      'testclient.demo',
    ]);
  });

  it('treats an explicit controller root as covering all its actions', () => {
    expect(reduceClaims(['testclient.demo'], CATALOG)).toEqual(['testclient.demo']);
    expect(
      reduceClaims(['testclient.demo', 'testclient.billing.list', 'testclient.billing.get'], CATALOG),
    ).toEqual(['testclient']);
  });

  it('treats an explicit service root as covering everything under it', () => {
    expect(
      reduceClaims(['testclient', 'testclient.demo.create', 'testclient.billing.list'], CATALOG),
    ).toEqual(['testclient']);
  });

  it('ignores retired actions — passed catalog only contains approved leaves', () => {
    // catalog missing 'demo.update' (e.g. it was retired): the three granted
    // actions complete the controller against the APPROVED set
    const withoutUpdate = CATALOG.filter((c) => `${c.service}.${c.controller}.${c.action}` !== 'testclient.demo.update');
    expect(
      reduceClaims(
        ['testclient.demo.create', 'testclient.demo.delete', 'testclient.demo.read'],
        withoutUpdate,
      ),
    ).toEqual(['testclient.demo']);
  });

  it('passes orphan/retired raw keys through untouched', () => {
    expect(reduceClaims([...DEMO_ALL, 'testclient.legacy.action'], CATALOG)).toEqual([
      'testclient.demo',
      'testclient.legacy.action',
    ]);
  });

  it('passes a service with no approved catalog entries through untouched', () => {
    expect(reduceClaims(['unknown.a.b', 'unknown.c'], CATALOG)).toEqual(['unknown.a.b', 'unknown.c']);
  });

  it('is independent per service and deterministic', () => {
    expect(
      reduceClaims(
        [
          'testclient.demo.update',
          'testclient.demo.create',
          'other.dashboard.view',
          'testclient.demo.delete',
          'testclient.demo.read',
          'other.dashboard.view',
        ],
        CATALOG,
      ),
    ).toEqual(['other.dashboard.view', 'testclient.demo']);
  });

  it('is idempotent', () => {
    const once = reduceClaims(DEMO_ALL, CATALOG);
    expect(reduceClaims(once, CATALOG)).toEqual(once);
  });

  it('returns empty for empty input', () => {
    expect(reduceClaims([], CATALOG)).toEqual([]);
  });
});
