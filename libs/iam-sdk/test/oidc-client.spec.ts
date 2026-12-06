import { afterEach, describe, expect, it, vi } from 'vitest';
import { IamOidcClientService } from '../src/oidc-client.service.js';

/**
 * Strict rotation makes a refresh token single-use: sending it twice looks
 * like a stolen-token replay and the IdP kills the whole family. These cases
 * pin the client-side guard — concurrent rotations of the same token collapse
 * into one request, so a double-fire never reaches the token endpoint twice.
 */
function makeClient() {
  return new IamOidcClientService({
    issuer: 'https://idp.test',
    clientId: 'demo-service',
    clientSecret: 'demo-secret',
    resource: 'https://idp.test/rs/inventory',
    redirectUri: 'https://svc.test/auth/callback',
  });
}

function tokenResponse(body: Record<string, unknown>) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('IamOidcClientService.refresh (single-flight)', () => {
  it('concurrent rotations of one token hit the token endpoint exactly once', async () => {
    const fetchMock = vi.fn(async () => tokenResponse({ access_token: 'at-2', refresh_token: 'rt-2' }));
    vi.stubGlobal('fetch', fetchMock);

    const client = makeClient();
    const [a, b, c] = await Promise.all([
      client.refresh('rt-1'),
      client.refresh('rt-1'),
      client.refresh('rt-1'),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Every caller observes the same rotated set — one sibling token, not three.
    expect(a.refresh_token).toBe('rt-2');
    expect(b).toBe(a);
    expect(c).toBe(a);
  });

  it('a later rotation of the same value is not served from a stale entry', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse({ access_token: 'at-2', refresh_token: 'rt-2' }))
      .mockResolvedValueOnce(tokenResponse({ access_token: 'at-3', refresh_token: 'rt-3' }));
    vi.stubGlobal('fetch', fetchMock);

    const client = makeClient();
    expect((await client.refresh('rt-1')).refresh_token).toBe('rt-2');
    expect((await client.refresh('rt-1')).refresh_token).toBe('rt-3');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('different tokens are rotated independently', async () => {
    const fetchMock = vi.fn(async () => tokenResponse({ access_token: 'at', refresh_token: 'rt-next' }));
    vi.stubGlobal('fetch', fetchMock);

    const client = makeClient();
    await Promise.all([client.refresh('rt-a'), client.refresh('rt-b')]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a failed rotation is not cached — its callers all see the error, the next call retries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ error: 'invalid_grant', error_description: 'refresh token already used' }),
      } as unknown as Response)
      .mockResolvedValueOnce(tokenResponse({ access_token: 'at', refresh_token: 'rt-next' }));
    vi.stubGlobal('fetch', fetchMock);

    const client = makeClient();
    const results = await Promise.allSettled([client.refresh('rt-1'), client.refresh('rt-1')]);

    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    expect((await client.refresh('rt-1')).refresh_token).toBe('rt-next');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
