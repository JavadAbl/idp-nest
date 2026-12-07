import type { Provider } from 'oidc-provider';
import type { INestApplication } from '@nestjs/common';

/**
 * Mount the oidc-provider where standard clients expect to find it.
 *
 * Two mounts, one handler:
 *
 * 1. `/oidc` — the protocol surface the app has always used (authorize,
 *    token, jwks, me, session/end). The mount prefix is stripped so the
 *    provider's routes match their defaults.
 *
 * 2. The ISSUER ROOT discovery document. Every standard OIDC library derives
 *    discovery from the issuer, not from a configured endpoint:
 *
 *        {issuer}/.well-known/openid-configuration
 *
 *    The issuer (`https://sso.corp.local`) has no path, so that request goes
 *    to the SITE ROOT — which, with only mount (1), 404s. A client configured
 *    with just the issuer could therefore never start discovery. This alias
 *    serves the same document there.
 *
 * The alias does not simply forward `req.url` unchanged: the document's
 * endpoints are built from the request's mount path (oidc_context `urlFor`).
 * Serving it at the root without a hint makes the provider advertise
 * `/auth`, `/token`… which do not exist. Setting `originalUrl` to the
 * `/oidc`-prefixed form is what keeps the advertised endpoints resolving.
 *
 * Proxies that terminate TLS in front of this app must route BOTH `/oidc/`
 * and `/.well-known/` to it (they are separate locations in nginx).
 */
const ISSUER_ROOT_DISCOVERY = [
  '/.well-known/openid-configuration',
  '/.well-known/oauth-authorization-server',
];

export interface OidcRequestLog {
  method: string;
  /** Path as the client sent it, including any mount/alias prefix. */
  url: string;
  status: number;
  location?: string;
  durationMs: number;
}

/** Extra route handled ahead of the provider (see MountOptions.userinfo). */
export type ExpressHandler = (req: any, res: any) => unknown;

export interface MountOptions {
  /**
   * `/oidc/me` handler. The provider's own userinfo rejects any access token
   * carrying an `aud` (lib/actions/userinfo.js), and every token this IdP
   * issues is a resource-indicator JWT — so the built-in route 401s on all of
   * them while discovery still advertises it. Pass a handler here to serve
   * the endpoint before the provider does.
   */
  userinfo?: ExpressHandler;
}

export function mountOidcProvider(
  app: INestApplication,
  provider: Provider,
  onRequest?: (entry: OidcRequestLog) => void,
  options: MountOptions = {},
): void {
  const handler = provider.callback();

  /** Serve one provider route, logging the client-facing URL when asked. */
  const serve = (
    req: any,
    res: any,
    opts: { routerPath: string; clientUrl: string; mountHint?: string },
  ) => {
    const started = Date.now();

    // `routerPath` is what the provider routes on (its own URL space);
    // `clientUrl` is what the caller actually requested, for the log.
    req.url = opts.routerPath;
    // oidc_context derives the advertised endpoint prefix as
    // originalUrl minus request.url — so this is what keeps /oidc in the
    // document when it is served from the issuer root.
    if (opts.mountHint) req.originalUrl = opts.mountHint;

    if (onRequest) {
      res.on('finish', () => {
        const location = res.getHeader?.('location');
        onRequest({
          method: String(req.method ?? 'GET'),
          url: opts.clientUrl,
          status: Number(res.statusCode ?? 0),
          location: location === undefined ? undefined : String(location),
          durationMs: Date.now() - started,
        });
      });
    }

    handler(req, res);
  };

  const httpAdapter = app.getHttpAdapter();

  // 1) The protocol surface under /oidc. Express strips the mount prefix from
  // req.url here, which is exactly the "provider's own URL space" it wants.
  httpAdapter.use('/oidc', (req: any, res: any) => {
    const stripped = String(req.url ?? '/') || '/';

    // UserInfo is handled here rather than by the provider: its own route
    // rejects any token with an `aud`, which is every token we issue. Also
    // accept the issuer-root alias, which discovery advertises as /oidc/me.
    if (options.userinfo && (stripped === '/me' || stripped.startsWith('/me?'))) {
      const started = Date.now();
      if (onRequest) {
        res.on('finish', () => {
          onRequest({
            method: String(req.method ?? 'GET'),
            url: `/oidc${stripped}`,
            status: Number(res.statusCode ?? 0),
            durationMs: Date.now() - started,
          });
        });
      }
      void options.userinfo(req, res);
      return;
    }

    // originalUrl already carries /oidc, so the mount prefix is derived.
    serve(req, res, { routerPath: stripped, clientUrl: `/oidc${stripped}` });
  });

  // 2) Issuer-root discovery. Express strips the alias path (leaving '/'),
  // so the URL is restored explicitly — otherwise the provider 404s.
  for (const path of ISSUER_ROOT_DISCOVERY) {
    httpAdapter.use(path, (req: any, res: any) => {
      serve(req, res, { routerPath: path, clientUrl: path, mountHint: `/oidc${path}` });
    });
  }
}
