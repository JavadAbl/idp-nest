# @idp/iam-sdk

Client-service SDK for the central SSO IdP (docs/04, docs/05). A new
service reaches **login + enforced claims with config only** — no bespoke
auth code.

## What's inside

| Piece | What it does |
| --- | --- |
| `@RequireClaim('svc.area.action')` | Route decorator. Enforced by `IamGuard`; **is** the catalog entry (scanner derives the service's catalog from these). |
| `IamGuard` | Bearer JWT verification against the IdP's JWKS (`iss` + `aud`), `hasClaim` dot-boundary matching, sid deny-cache check. |
| `DenyCacheService` | In-memory revoked-`sid` set + per-user claims version, primed by broker events. |
| `IamBrokerService` | Signs + publishes `iam.claims.catalog.sync`; consumes `iam.session.revoked` / `iam.user.claims.updated` (HMAC-verified, freshness-checked). No grant API — the IdP console is the only writer of who holds a claim. |
| `CatalogScannerService` | Walks the Express router stack at bootstrap, derives the catalog from `@RequireClaim` metadata, publishes + hourly heartbeat. |
| `IamOidcClientService` | Authorization URL builder (PKCE + resource indicator + auto `prompt=consent` for offline_access), code exchange, strict-rotation refresh. |

Drivers: `AmqpBrokerDriver` (RabbitMQ, topic exchange `iam`) and
`MemoryBrokerDriver` (dev/tests).

## Wiring a service

```typescript
import { IamSdkModule, IamGuard, RequireClaim } from '@idp/iam-sdk';

@Module({
  imports: [
    IamSdkModule.forRoot({
      service: 'inventory',                              // your namespace
      issuer: 'https://sso.corp.local',
      resource: 'https://sso.corp.local/rs/inventory',
      clientId: 'inventory',
      clientSecret: process.env.OIDC_CLIENT_SECRET!,
      redirectUri: 'https://inventory.corp.local/oidc/callback',
      serviceKey: process.env.BROKER_KEY!,               // issued by the IdP
      idpBrokerKey: process.env.IDP_BROKER_KEY!,         // IdP's public key
      brokerUrl: process.env.BROKER_URL,                 // omit in dev → memory
    }),
  ],
  controllers: [ProductsController],
})
export class AppModule {}
```

```typescript
@Controller('products')
@UseGuards(IamGuard)
export class ProductsController {
  @Get()
  @RequireClaim('inventory.products.list', 'View products')
  list() { … }

  @Delete(':id')
  @RequireClaim('inventory.products.delete', 'Delete product')
  remove(@Param('id') id: string) { … }
}
```

After `app.listen()`, start the catalog sync (derives the catalog from the
decorators and publishes it to the IdP; published entries land **grantable**
immediately — there is no approval queue, and an admin must still grant them):

```typescript
const scanner = app.get(CatalogScannerService);
await startIamCatalogSync(scanner, app.getHttpServer());
```

Login redirect (PKCE + resource indicator + automatic `prompt=consent` when
`offline_access` is in scope — without it refresh tokens are dropped):

```typescript
const oidc = app.get(IamOidcClientService);
const pkce = oidc.createPkce();
// persist pkce.verifier + pkce.state with the user's session…
res.redirect(oidc.authorizationUrl(pkce));

// in your callback handler:
const cb = oidc.codeFromCallback(req.url); // { code, state } | null
const tokens = await oidc.codeExchange(cb!.code, pkce.verifier);
// later: tokens = await oidc.refresh(tokens.refresh_token!)  (strict rotation)
```

Refresh is **single-flight per token**: rotation is strict on the IdP side (a
reused refresh token is treated as theft and revokes the whole family), so
concurrent callers holding the same token share one in-flight request instead
of racing. Two tabs or a retried request therefore rotate once. This dedupe is
process-local — hand a given refresh token to one process at a time.

## Revocation semantics

The IdP publishes `iam.session.revoked { sid, sub }` on every logout/force-
logout. The SDK verifies + applies it to the deny-cache in seconds — a
revoked session's access token dies **on its next request**, not at `exp`.
`iam.user.claims.updated` bumps a per-user version for cache-flush logic.

## Wire compatibility

`hasClaim` and the HMAC envelope are byte-for-byte mirrors of the IdP's
implementations (`src/common/utils/claims.ts`,
`src/common/infrastructure/broker/broker.contracts.ts`). If you change
matching or signing semantics on either side, change both — the shared
fixture tests (`test/envelope.spec.ts` here, `test/broker.contracts.spec.ts`
in the IdP) must stay in agreement.
