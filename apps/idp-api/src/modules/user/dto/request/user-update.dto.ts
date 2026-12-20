import { IsString, IsOptional, MaxLength, IsIn, MinLength, IsEmail } from 'class-validator';

export class UserUpdateDto {
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  username?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  displayName?: string | null;

  @IsOptional()
  @IsString()
  @IsIn(['active', 'disabled'])
  status?: 'active' | 'disabled';

  @IsOptional()
  @IsString()
  @MinLength(10)
  @MaxLength(128)
  password?: string; // admin password change (local users only; permanent)
}
