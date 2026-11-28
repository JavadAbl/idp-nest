import { IsString, IsOptional, MaxLength, IsIn, MinLength } from 'class-validator';

export class UserUpdateDto {
  @IsString()
  @IsIn(['active', 'disabled'])
  status?: 'active' | 'disabled';

  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(128)
  password?: string; // admin reset (local users only)
}
