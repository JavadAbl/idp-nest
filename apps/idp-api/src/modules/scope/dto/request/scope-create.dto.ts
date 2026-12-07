import { IsArray, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength, ArrayMinSize, ArrayMaxSize } from 'class-validator';

/**
 * Create a claim scope (docs/06): a named bundle of service namespaces.
 * A client bound to this scope only receives claims from these services.
 */
export class ScopeCreateDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(50)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  /** Bare service namespaces, e.g. ['hr'] — must match claim-key prefixes. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MinLength(2, { each: true })
  @MaxLength(50, { each: true })
  services: string[];
}
