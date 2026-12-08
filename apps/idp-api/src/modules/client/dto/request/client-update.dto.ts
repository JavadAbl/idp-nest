import { IsArray, ArrayMinSize, ArrayMaxSize, IsOptional, IsString, MinLength, MaxLength, IsNotEmpty, IsUUID } from 'class-validator';
import { IsHttpUrlAllowingLocalhost } from '#common/dto/validators/is-http-url-allowing-localhost.js';

/** Update an existing client. All fields optional; absent = unchanged. */
export class ClientUpdateDto {
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  clientName?: string;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsHttpUrlAllowingLocalhost({ each: true })
  redirectUris?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsHttpUrlAllowingLocalhost({ each: true })
  postLogoutRedirectUris?: string[];

  /** Client is disabled when present (no active client disable column exists;
   *  rotating the secret is the practical kill-switch until then). */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  notes?: string;

  /** Reassign the claim scopes. Present = REPLACE the whole set ([] clears
   *  all — own-namespace claims only); absent = unchanged. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID(undefined, { each: true })
  scopeIds?: string[];
}
