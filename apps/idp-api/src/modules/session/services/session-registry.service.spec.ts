import { describe, expect, it, vi } from 'vitest';
import { SessionRegistryService } from './session-registry.service.js';

/**
 * Registry reconciliation only — the revoke flows need a live provider and are
 * covered by the phase4 e2e. What matters here: "active" never means "lapsed",
 * and the sweep is the one writer of the `expired` state.
 */
function service(session: {
  updateMany: (args: unknown) => Promise<{ count: number }>;
  findMany: (args: unknown) => Promise<unknown[]>;
}) {
  return new SessionRegistryService(
    { session } as never,
    {} as never,
    {} as never,
    'key',
    {} as never,
    {} as never,
    {} as never,
  );
}

describe('SessionRegistryService', () => {
  it('sweep flips lapsed active rows to expired and reports the count', async () => {
    const updateMany = vi.fn(async (_args: unknown) => ({ count: 3 }));
    const svc = service({ updateMany, findMany: async () => [] });

    expect(await svc.sessionSweepExpired()).toBe(3);

    const { where, data } = updateMany.mock.calls[0]![0] as unknown as {
      where: { status: string; expiresAt: { lte: Date } };
      data: { status: string };
    };
    expect(where.status).toBe('active');
    expect(where.expiresAt.lte).toBeInstanceOf(Date);
    expect(data.status).toBe('expired');
  });

  it('sweep is a no-op return value when nothing has lapsed', async () => {
    const svc = service({ updateMany: async () => ({ count: 0 }), findMany: async () => [] });
    expect(await svc.sessionSweepExpired()).toBe(0);
  });

  it('active listing excludes lapsed rows even before the next sweep', async () => {
    const findMany = vi.fn(async (_args: unknown) => [] as unknown[]);
    const svc = service({ updateMany: async () => ({ count: 0 }), findMany });

    await svc.sessionGetActive('user-1');

    const { where } = findMany.mock.calls[0]![0] as unknown as {
      where: { status: string; expiresAt: { gt: Date }; userId?: string };
    };
    expect(where.status).toBe('active');
    expect(where.expiresAt.gt).toBeInstanceOf(Date);
    expect(where.userId).toBe('user-1');
  });

  // clientIds is a JSON-string column; the API must never leak '["a"]' as a
  // string — the admin page renders it as badges (broke the first /sessions
  // iteration). Malformed rows degrade to [] instead of throwing.
  it('active listing parses the clientIds JSON string into a real array', async () => {
    const findMany = vi.fn(
      async () =>
        [
          { id: 's1', clientIds: '["fixture-client-a","fixture-client-b"]' },
          { id: 's2', clientIds: '[]' },
          { id: 's3', clientIds: 'not-json' },
        ] as unknown[],
    );
    const svc = service({ updateMany: async () => ({ count: 0 }), findMany });

    const rows = await svc.sessionGetActive();

    expect(rows[0]!.clientIds).toEqual(['fixture-client-a', 'fixture-client-b']);
    expect(rows[1]!.clientIds).toEqual([]);
    expect(rows[2]!.clientIds).toEqual([]); // malformed → [], not a throw
  });
});
