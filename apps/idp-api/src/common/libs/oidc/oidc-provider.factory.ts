import { Provider } from 'oidc-provider';
import type { Configuration } from 'oidc-provider';
import { interactionPolicy } from 'oidc-provider';
import { ConsoleLogger } from '@nestjs/common';
import * as fs from 'node:fs';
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
  /** The shared Redis connection — ALL runtime protocol state lives there
   * (docs/05) so every replica can serve any request. */
  redis: RedisLike;
}

/** OIDC protocol scopes the provider itself manages (discovery,
 * claims mapping). Everything else in a scope request is a claim-scope. */
const STATIC_SCOPES = new Set(['openid', 'profile', 'email', 'offline_access']);

/** The claim-scope names assigned to a client (at most one today — the
 * schema's OidcClient.scopeId is M:1). Empty when none is assigned. */
async function assignedScopeNames(prisma: PrismaProvider, clientId: string): Promise<string[]> {
  const client = await prisma.oidcClient.findUnique({
    where: { clientId },
    select: { scope: { select: { name: true } } },
  });
  return client?.scope ? [client.scope.name] : [];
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

  // 'Client' model reads from Prisma (OidcClient table); every other model —
  // codes, grants, tokens, sessions, interactions — is Redis-backed, so a
  // request served by any replica sees the same protocol state.
  const adapter = (name: string) =>
    name === 'Client'
      ? new PrismaClientAdapter(prisma, new RedisOidcAdapter('Client', deps.redis))
      : new RedisOidcAdapter(name, deps.redis);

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
        getResourceServerInfo: async (ctx, resourceIndicator) => {
          // Resource identifiers are service namespaces: https://sso.corp.local/rs/inventory
          const namespace = resourceIndicator.split('/rs/')[1];
          if (!namespace) {
            ctx.throw(400, 'invalid_target', { error_description: 'unknown resource server' });
          }

          // Claim-scope widening (docs/06): a client's tokens carry its own
          // namespace's claims by default. Admin-assigned scopes may WIDEN
          // that set — but only when the client exercises them, by sending
          // the scope name in the authorization request's scope parameter.
          // Validation happens HERE, the single choke point both the
          // authorization and the token endpoints call (resolveRequested
          // Resources → getResourceServerInfo).
          //
          // Requested scope names split into statics (openid profile email
          // offline_access — provider-managed) and claim-scopes. A requested
          // claim-scope the client is NOT assigned is rejected with
          // invalid_scope — silently ignoring it would hand the client an
          // access token whose scope claim omits a name it asked for, which
          // standards libraries (correctly) treat as a hard error.
          const clientId = ctx.oidc?.client?.clientId as string | undefined;
          if (clientId && ctx.oidc?.params) {
            const requested = ctx.oidc.params.scope;
            const requestedScopes =
              requested instanceof Set ? [...requested] : typeof requested === 'string' ? requested.split(' ') : [];
            const statics = STATIC_SCOPES;
            const claimScopes = requestedScopes.filter((s) => !statics.has(s));

            if (claimScopes.length > 0) {
              const client = await prisma.oidcClient.findUnique({
                where: { clientId },
                select: { scope: { select: { name: true } } },
              });
              const assigned = client?.scope?.name;
              for (const name of claimScopes) {
                if (name !== assigned) {
                  ctx.oidc.params.scope = undefined; // checkScope already ran; stop the grant from saving the bogus name
                  ctx.throw(
                    400,
                    'invalid_scope',
                    { error_description: `scope '${name}' is not assigned to client '${clientId}'` },
                  );
                }
              }
            }
          }

          return {
            // The resource server ADVERTISES the assigned claim-scope name so
            // it survives protocol filtering: the AT's scope claim is the
            // grant's resource scope filtered by this list
            // (grant_authorization.js getResourceScopeFiltered). Riding the
            // scope claim is what makes widening survive refresh (the RT
            // carries scope; the refreshed AT re-derives claims from it) and
            // tells standards clients what was granted without a custom
            // endpoint. With no assigned scope the list is just the statics.
            scope: [...STATIC_SCOPES, ...(clientId ? await assignedScopeNames(prisma, clientId) : [])].join(' '),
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
      // Scope → claims. The KEY is a scope NAME and the value is the list of
      // claims it releases (oidc-provider `collectScopes`: only object/array
      // values become scopes). Writing this as a flat `{ sub: null, … }` map
      // instead — the shape this file used to have — defines no scopes at
      // all: `profile`/`email` are silently dropped from every request, and
      // discovery advertises only `openid`. The id_token then carries nothing
      // but sub/nonce/aud/exp/iat/iss.
      //
      // `claims[]` (the authorization payload services actually authorize on)
      // is separate — it rides in the ACCESS token via extraTokenClaims.
      openid: ['sub'],
      profile: ['preferred_username', 'name', 'auth_source'],
      email: ['email'],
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
      const at = token as {
        accountId?: string;
        sessionUid?: string;
        clientId?: string;
        scope?: string;
        resourceServer?: { identifier?: () => string };
      };
      if (!at.accountId) return undefined;
      const extra: Record<string, unknown> = {};

      // sid — services key their deny-cache on it (docs/05 revocation flow)
      if (at.sessionUid) extra.sid = at.sessionUid;

      // claims[] — the user's grants inside the token's allowed namespaces:
      // the resource namespace by default, widened by claim scopes the client
      // REQUESTED and is assigned (docs/06). The AT's scope claim (set by the
      // provider from the grant, filtered by the resource server's advertised
      // scopes) is the transport: it carries the exercised claim-scope names
      // through refresh, where there is no authorization request to consult.
      // claimsGetForUser re-checks assignment against the live DB, so a scope
      // unassigned after issuance stops widening on the next token.
      const resource = at.resourceServer?.identifier?.();
      const namespace = resource?.split('/rs/')[1];
      if (namespace && at.accountId) {
        const requestedScopes = (at.scope ?? '').split(' ').filter((s) => !STATIC_SCOPES.has(s));
        const claims = await claimsService.claimsGetForUser(at.accountId, namespace, at.clientId, requestedScopes);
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

  // Trust X-Forwarded-Proto/Host for the URLs the provider derives itself.
  // `Provider` extends Koa: discovery's endpoint URLs are built from the
  // REQUEST (`oidc_context.urlFor` → `new URL(path, ctx.href)`), not from the
  // configured issuer. Behind a TLS-terminating proxy the app only sees plain
  // HTTP, so without this a client is handed `http://…` endpoints while
  // discovery's `issuer` (and every token's `iss`) says `https://…` — a
  // mismatch standards libraries reject. Mirrors the Express-level
  // `app.enable('trust proxy')` in main.ts.
  provider.proxy = true;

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
