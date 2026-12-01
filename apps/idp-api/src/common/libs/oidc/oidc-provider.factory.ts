import { Provider } from 'oidc-provider';
import type { Configuration } from 'oidc-provider';
import { interactionPolicy } from 'oidc-provider';
import { ConsoleLogger } from '@nestjs/common';
import * as fs from 'node:fs';
import { MemoryOidcAdapter } from './adapters/memory.adapter.js';
import { PrismaClientAdapter } from './adapters/prisma-client.adapter.js';
import { RedisOidcAdapter, type RedisLike } from './adapters/redis.adapter.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { ClaimsServiceContract } from '#modules/claims/contracts/claims-service.contract.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';

export interface ProviderDeps {
  config: OidcConfigs;
  prisma: PrismaProvider;
  claimsService: ClaimsServiceContract;
  usersService: UsersServiceContract;
  /** Set in prod (REDIS_URL) — runtime protocol state then lives in Redis
   * instead of the process-local memory store (docs/05). */
  redis?: RedisLike;
}

/**
 * oidc-provider 9.x factory (docs/02, docs/04, docs/05).
 *
 * Key decisions wired here (verified against installed 9.15.1):
 * - No devInteractions; custom interactions.url → /api/interaction/:uid (Nest controller)
 * - Interaction policy: login prompt only (internal IdP — consent skipped; docs/01 scope)
 * - rotateRefreshToken: always true (strict rotation; replay ⇒ adapter replay check
 *   + refresh action revokes the whole grant = family revocation)
 * - features.resourceIndicators: per-service JWT access tokens (aud = service
 *   identifier), accessTokenFormat 'jwt', ES256 from the provider keystore
 * - extraTokenClaims: claims[] (filtered to the token's resource namespace) + sid
 * - Clients come from Prisma (OidcClient table) via the adapter's Client model
 */
export function createOidcProvider(deps: ProviderDeps): Provider {
  const { config, prisma, claimsService, usersService } = deps;

  const jwks = JSON.parse(fs.readFileSync(config.jwksPath, 'utf-8'));

  // Internal IdP — no consent screen, but the consent PROMPT must stay
  // registered: oidc-provider drops `offline_access` from the requested scope
  // unless the request carries prompt=consent (spec, actions/authorization/
  // scopes.js), and rejects prompt=consent outright when no consent prompt is
  // in the policy. We keep the prompt with zero checks — it is then always
  // resolved by the `consent: { grantId }` result our login interaction
  // submits (finishLogin), so the end-user never sees a consent page.
  const { base, Prompt } = interactionPolicy;
  const policy = base();
  policy.remove('consent');
  policy.add(new Prompt({ name: 'consent', requestable: true }));

  // 'Client' model reads from Prisma (OidcClient table); everything else uses
  // the runtime store — Redis in prod (REDIS_URL), process memory in dev/test.
  const runtimeAdapter = new MemoryOidcAdapter('runtime');
  const adapter = (name: string) =>
    name === 'Client'
      ? new PrismaClientAdapter(prisma, runtimeAdapter)
      : deps.redis
        ? new RedisOidcAdapter(name, deps.redis)
        : new MemoryOidcAdapter(name);

  const provider = new Provider(config.issuer, {
    adapter,

    jwks: { keys: jwks.keys },
    rotateRefreshToken: () => true,

    cookies: {
      keys: config.cookieKeys,
      long: { signed: true },
      short: { signed: true },
    },

    ttl: {
      AccessToken: config.ttlAccess,
      RefreshToken: config.ttlRefresh,
      Session: config.ttlSession,
      IdToken: config.ttlAccess,
      Grant: config.ttlRefresh,
      Interaction: 10 * 60, // login page gets 10 minutes
    },

    features: {
      devInteractions: { enabled: false },
      resourceIndicators: {
        enabled: true,
        defaultResource: (_ctx, _client, oneOf) => oneOf?.[0], // pick the (single) requested resource
        getResourceServerInfo: (ctx, resourceIndicator) => {
          // Resource identifiers are service namespaces: https://sso.corp.local/rs/inventory
          const namespace = resourceIndicator.split('/rs/')[1];
          if (!namespace) {
            ctx.throw(400, 'invalid_target', { error_description: 'unknown resource server' });
          }
          return {
            scope: 'openid profile email offline_access',
            accessTokenTTL: config.ttlAccess,
            accessTokenFormat: 'jwt',
            // jwt omitted → default ES256 from provider keystore
          };
        },
      },
      backchannelLogout: {
        enabled: true,
      },
    },

    interactions: {
      policy,
      url: (ctx, interaction) => `/interaction/${encodeURIComponent(interaction.uid)}`,
    },

    claims: {
      // id_token / userinfo claims — the claims[] array travels in the access token instead
      // (extraTokenClaims below), services read it from the AT.
      sub: null,
      preferred_username: null,
      name: null,
      email: null,
      auth_source: null,
    },

    findAccount: async (ctx, sub) => {
      const user = await usersService.userGetById(sub);
      if (!user) return undefined;

      return {
        accountId: user.id,
        async claims(_use, _scope) {
          return {
            sub: user.id,
            preferred_username: user.username,
            name: user.displayName ?? user.username,
            email: user.email,
            auth_source: user.source,
          };
        },
      };
    },

    extraTokenClaims: async (ctx, token) => {
      // ClientCredentials tokens have no account — claims/sid only apply to user tokens.
      const at = token as { accountId?: string; sessionUid?: string; resourceServer?: { identifier?: () => string } };
      if (!at.accountId) return undefined;
      const extra: Record<string, unknown> = {};

      // sid — services key their deny-cache on it (docs/05 revocation flow)
      if (at.sessionUid) extra.sid = at.sessionUid;

      // claims[] — the user's grants filtered to this token's resource namespace.
      // With no resource indicator there is no service namespace, so no claims.
      const resource = at.resourceServer?.identifier?.();
      const namespace = resource?.split('/rs/')[1];
      if (namespace && at.accountId) {
        const claims = await claimsService.claimsGetForUser(at.accountId, namespace);
        if (claims.length > 0) extra.claims = claims;
      }

      return extra;
    },

    pkce: { required: () => true },

    clientDefaults: {
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic',
      id_token_signed_response_alg: 'ES256',
    },
  } satisfies Configuration);

  return provider;
}

/**
 * Wire `session.saved` → the Session registry (docs/05). Kept OUT of the
 * factory's DI graph so OidcModule need not import SessionModule (which
 * depends on OidcModule for the provider token — would be circular).
 * SessionModule calls this from its onModuleInit.
 */
export function registerSessionRegistryHook(
  provider: Provider,
  sessionRegistry: {
    sessionUpsert: (s: { id: string; userId: string; expiresAt: Date }) => Promise<void>;
    sessionTouch: (sessionId: string, clientId: string) => Promise<void>;
    recordGrantRevoked: (grantId: string, accountId?: string) => Promise<void>;
  },
): void {
  const logger = new ConsoleLogger('oidc');
  provider.on('session.saved', (session) => {
    const s = session as unknown as { accountId?: string; uid: string; exp: number };
    // Pre-login saves (interaction cookie sessions, no account yet) are skipped.
    if (!s.accountId) return;
    sessionRegistry
      .sessionUpsert({ id: s.uid, userId: s.accountId, expiresAt: new Date(s.exp * 1000) })
      .catch((err) => logger.warn(`session registry upsert failed: ${err}`));
  });
  // Record WHICH clients a session uses — back-channel logout fans out over
  // exactly this list (docs/05). Token models carry sessionUid + clientId
  // directly (the <kind>.issued events pass the model, no ctx).
  const touch = (model: unknown) => {
    const t = model as { sessionUid?: string; clientId?: string };
    if (t.sessionUid && t.clientId) {
      void sessionRegistry.sessionTouch(t.sessionUid, t.clientId);
    }
  };
  provider.on('access_token.issued', touch);
  // The runtime emits `<snakeCase(kind)>.<event>` for every model
  // (base_model.emit), so 'refresh_token.issued' fires for real — but
  // @types/oidc-provider's event map omits that literal (only consumed/
  // destroyed/saved are listed). Forward through the generic emit instead
  // of `on` to stay typed without losing the event.
  provider.on('refresh_token.saved', touch);
  void provider;
  // Reuse detection (docs/08): replaying a consumed refresh token makes the
  // provider revoke the whole grant family — audit it (grant.revoked also
  // fires for end-user revocations; both are security-relevant).
  provider.on('grant.revoked', (ctx, grantId) => {
    const accountId = (ctx as { oidc?: { account?: { accountId?: string } } }).oidc?.account?.accountId;
    void sessionRegistry.recordGrantRevoked(String(grantId), accountId);
  });
}
