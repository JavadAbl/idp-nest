import { IsString, IsNotEmpty, MaxLength, MinLength, IsArray, ArrayMinSize, ArrayMaxSize, IsOptional, IsUUID } from 'class-validator';
import { IsHttpUrlAllowingLocalhost } from '#common/dto/validators/is-http-url-allowing-localhost.js';

/**
 * Register an OIDC client (docs/06 — the admin decides which services may
 * authenticate). The secret is GENERATED server-side (32 bytes, base64url)
 * and returned exactly once in the 201 response — never stored in plaintext
 * logs, never echoed by GET.
 */
export class ClientCreateDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(100)
  clientId: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(200)
  clientName: string;

  /** Claims namespace + broker audience for this service, e.g. 'inventory'. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(50)
  serviceNamespace: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsHttpUrlAllowingLocalhost({ each: true })
  redirectUris: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsHttpUrlAllowingLocalhost({ each: true })
  postLogoutRedirectUris?: string[];

  /** Optional back-channel logout endpoints (docs/14 §1.8): the IdP POSTs
   *  a signed logout_token here when the session dies. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsHttpUrlAllowingLocalhost({ each: true })
  backchannelLogoutUris?: string[];

  /** Claim scopes to ASSIGN (docs/06, M:N): each one the client later
   *  REQUESTS widens its token claims by that scope's services. Empty /
   *  omitted = own-namespace claims only (the default). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  scopeIds?: string[];
}
