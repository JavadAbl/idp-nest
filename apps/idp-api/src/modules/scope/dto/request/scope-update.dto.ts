import { IsArray, IsOptional, IsString, MaxLength, MinLength, ArrayMinSize, ArrayMaxSize } from 'class-validator';

/** Update a claim scope: any of name / description / the service bundle. */
export class ScopeUpdateDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string | null;

  /** Replaces the whole service bundle when present. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MinLength(2, { each: true })
  @MaxLength(50, { each: true })
  services?: string[];
}
