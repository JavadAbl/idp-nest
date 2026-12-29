import { Provider } from 'oidc-provider';
import type { Configuration } from 'oidc-provider';
import { interactionPolicy } from 'oidc-provider';
import { ConsoleLogger } from '@nestjs/common';
import { PrismaClientAdapter } from './adapters/prisma-client.adapter.js';
import { RedisOidcAdapter, type RedisLike } from './adapters/redis.adapter.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { OidcConfigs } from '#common/config/configs/oidc.config.js';
import { ClaimsServiceContract } from '#modules/claims/contracts/claims-service.contract.js';
import { UsersServiceContract } from '#modules/user/contracts/user-service.contract.js';
import type { TokenSettingsService } from '#modules/security/services/token-settings.service.js';
import {
  renderLogoutConfirmPage,
  renderLogoutDonePage,
} from '#modules/identity/views/logout-page.js';

export interface ProviderDeps {
  config: OidcConfigs;
  prisma: PrismaProvider;
  claimsService: ClaimsServiceContract;
  usersService: UsersServiceContract;
  /** The shared Redis connection — ALL runtime protocol state lives there
   * (docs/05) so every replica can serve any request. */
  redis: RedisLike;
  /** Runtime-editable token lifetimes (admin console → Tokens section).
   *  Optional only so non-DI callers (none today) keep compiling; the
   *  OidcModule always passes the real service. */
  tokenSettings?: Pick<TokenSettingsService, 'ttlFor'>;
  /** Runtime-editable logout flow (admin console → Logout). Read live by
   *  the provider's logoutSource hook; absent ⇒ 'all-apps' (the default). */
  logoutSettings?: { get: () => Promise<{ mode: 'choice' | 'all-apps' }> };
}

/** OIDC protocol scopes the provider itself manages (discovery,
 * claims mapping). Everything else in a scope request is a claim-scope. */
const STATIC_SCOPES = new Set(['openid', 'profile', 'email', 'offline_access']);

/** The claim-scope names ASSIGNED to a client (M:N via ClientScope). Empty
 * when none are assigned. */
async function assignedScopeNames(prisma: PrismaProvider, clientId: string): Promise<string[]> {
  const client = await prisma.oidcClient.findUnique({
    where: { clientId },
    select: { scopes: { select: { scope: { select: { name: true } } }, orderBy: { createdAt: 'asc' } } },
  });
  return (client?.scopes ?? []).map((s) => s.scope.name);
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
  const { config, prisma, claimsService, usersService, tokenSettings, logoutSettings } = deps;

  // Token lifetimes are admin-editable at runtime (admin console → Tokens,
  // persisted in AppSetting). oidc-provider validates its configuration ONCE
  // at construction, but TTL entries may be plain functions
  // (configuration.js checkTTL) — so the provider is built with closures that
  // read the LIVE value on every issuance. A console save therefore takes
  // effect on the next issued token with no restart and no provider rebuild;
  // already-issued tokens keep their original exp (JWTs are immutable).
  // Without the service (should not happen via OidcModule) the env boot
  // defaults apply — identical to the previous static behavior.
  const liveTtl = (kind: 'access' | 'refresh' | 'session', fallback: number) => () =>
    tokenSettings ? tokenSettings.ttlFor(kind) : fallback;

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

    jwks: { keys: config.jwks.keys },
    rotateRefreshToken: () => true,

    cookies: {
      keys: config.cookieKeys,
      long: { signed: true },
      short: { signed: true },
    },

    ttl: {
      AccessToken: liveTtl('access', config.ttlAccess),
      RefreshToken: liveTtl('refresh', config.ttlRefresh),
      Session: liveTtl('session', config.ttlSession),
      IdToken: liveTtl('access', config.ttlAccess),
      Grant: liveTtl('refresh', config.ttlRefresh),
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
          // namespace's claims by default. Admin-assigned scopes (M:N) may
          // WIDEN that set — but only when the client exercises them, by
          // sending their names in the authorization request's scope
          // parameter (any subset of its assignments; the namespaces UNION).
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
              const assigned = new Set(await assignedScopeNames(prisma, clientId));
              for (const name of claimScopes) {
                if (!assigned.has(name)) {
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
            // The resource server ADVERTISES the assigned claim-scope names
            // so they survive protocol filtering: the AT's scope claim is the
            // grant's resource scope filtered by this list
            // (grant_authorization.js getResourceScopeFiltered). Riding the
            // scope claim is what makes widening survive refresh (the RT
            // carries scope; the refreshed AT re-derives claims from it) and
            // tells standards clients what was granted without a custom
            // endpoint. With no assigned scopes the list is just the statics.
            scope: [...STATIC_SCOPES, ...(clientId ? await assignedScopeNames(prisma, clientId) : [])].join(' '),
            accessTokenTTL: tokenSettings ? tokenSettings.ttlFor('access') : config.ttlAccess,
            accessTokenFormat: 'jwt',
            // jwt omitted → default ES256 from provider keystore
          };
        },
      },
      backchannelLogout: {
        enabled: true,
      },
      // RP-initiated logout (/oidc/session/end): oidc-provider's default
      // dialog is an unstyled Roboto card that looks nothing like the
      // brand. Both render hooks are replaced with the branded v4 views
      // (identity/views/logout-page.ts) so the sign-out flow happens in
      // the same animated scene as the login — vault, motes, teal panel.
      //
      // Contract (provider v9 end_session.js): logoutSource receives the
      // ready-made xsrf form, which the view embeds VERBATIM (the e2e
      // suite greps the xsrf value from the page and posts it back).
      // The "yes" button submits name="logout" value="yes" for a full
      // IdP sign-out; the other button submits without it (stay signed
      // in — only the requesting client's grant is dropped).
      rpInitiatedLogout: {
        enabled: true,
        logoutSource: async (ctx, formHtml) => {
          // Live admin-console setting (5s cache): 'all-apps' (the default)
          // removes the stay-signed-in branch and auto-submits when the
          // request carried a valid id_token_hint (the branch that can safely
          // skip the click — without one, a bare GET with client_id must
          // still wait for user confirmation); 'choice' shows the standard
          // yes/no confirmation.
          const mode = logoutSettings ? (await logoutSettings.get()).mode : 'all-apps';
          const hasIdTokenHint =
            typeof ctx.oidc.params?.id_token_hint === 'string' && ctx.oidc.params.id_token_hint.length > 0;
          ctx.type = 'html';
          ctx.body = renderLogoutConfirmPage({
            host: ctx.host,
            clientName: ctx.oidc.client?.clientName ?? ctx.oidc.client?.clientId ?? null,
            formHtml,
            mode,
            autoSubmit: mode === 'all-apps' && hasIdTokenHint,
          });
        },
        // The provider lands BOTH confirm buttons on this route; the STAY
        // branch ("no") forwards client_id to it (end_session.js
        // forwardClientId: !usePostLogoutUri && !params.logout), the full
        // sign-out branch does not. client_id present ⇒ the user CANCELED:
        // the IdP session survives and the page must not claim a sign-out.
        // (The success action resolves the forwarded client via
        // Client.find before this hook runs, so ctx.oidc.client carries it.)
        postLogoutSuccessSource: async (ctx) => {
          ctx.type = 'html';
          ctx.body = renderLogoutDonePage({
            clientName: ctx.oidc.client?.clientName ?? ctx.oidc.client?.clientId ?? null,
            canceled: ctx.oidc.params?.client_id !== undefined,
          });
        },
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
      // Status gate: login requires status='active' AND adEnabled (docs/03).
      // Either flag being disabled must block account resolution here, or
      // id_token/userinfo issuance would keep serving a disabled account.
      if (user.status !== 'active' || user.adEnabled === false) return undefined;

      // Per-namespace gate: account resolution for a client must require an
      // ACTIVE membership in that client's namespace (a disabled membership
      // means the user may not log in / receive tokens for this namespace).
      const clientId = (ctx as { oidc?: { client?: { clientId?: string } } }).oidc?.client?.clientId;
      if (clientId) {
        const client = await prisma.oidcClient.findUnique({
          where: { clientId },
          select: { serviceNamespace: true },
        });
        if (client) {
          const membership = await prisma.userNamespace.findUnique({
            where: { userId_service: { userId: user.id, service: client.serviceNamespace } },
            select: { status: true },
          });
          if (membership?.status !== 'active') return undefined;
        }
      }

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

      // preferred_username — the human-readable login name, in the ACCESS
      // token itself (docs/04 §example payload): resource services and
      // relying clients read "signed in as jdoe" straight from the AT, no
      // /userinfo round-trip. Same value findAccount serves for id_token /
      // userinfo (user.username) — one source, both surfaces.
      const user = await usersService.userGetById(at.accountId);
      // Status gate (docs/03): refuse to enrich a token for an account that
      // is admin-disabled OR directory-disabled — the login path refuses it,
      // and so must every later issuance (refresh, userinfo).
      if (!user || user.status !== 'active' || user.adEnabled === false) return undefined;
      extra.preferred_username = user.username;

      // claims[] — the user's grants inside the token's allowed namespaces:
      // the resource namespace by default, widened by the UNION of every
      // claim scope the client REQUESTED and is assigned (docs/06, M:N).
      // The AT's scope claim (set by the provider from the grant, filtered
      // by the resource server's advertised scopes) is the transport: it
      // carries the exercised claim-scope names through refresh, where there
      // is no authorization request to consult. claimsGetForUser re-checks
      // assignment against the live DB, so a scope unassigned after issuance
      // stops widening on the next token.
      const resource = at.resourceServer?.identifier?.();
      const namespace = resource?.split('/rs/')[1];
      if (namespace && at.accountId) {
        // Per-namespace gate: a disabled membership in the resource namespace
        // stops enrichment/claims for that namespace even if the global
        // account is still active.
        const membership = await prisma.userNamespace.findUnique({
          where: { userId_service: { userId: at.accountId, service: namespace } },
          select: { status: true },
        });
        if (membership?.status !== 'active') return undefined;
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
    sessionEnded: (sessionId: string, userId: string) => Promise<void>;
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
  // RP-initiated logout ("yes, sign out"): oidc-provider revokes every grant
  // in the session and destroys the Redis session (end_session.js) but calls
  // NO IdP hook — so without this the registry row stays `active`, no audit
  // event is written, the shared deny-list is not primed, and services get no
  // iam.session.revoked until the access token expires. BaseModel.emit fires
  // `<snake_case(kind)>.<event>` — session.destroyed — with the model.
  provider.on('session.destroyed', (session) => {
    const s = session as unknown as { uid?: string; accountId?: string };
    // No accountId ⇒ an anonymous/pre-login session; nothing to revoke.
    if (!s.uid || !s.accountId) return;
    void sessionRegistry
      .sessionEnded(s.uid, s.accountId)
      .catch((err) => logger.warn(`session registry end-session hook failed: ${err}`));
  });
}
