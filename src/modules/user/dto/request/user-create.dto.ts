import { IsString, IsNotEmpty, MaxLength, IsOptional, IsEmail, MinLength } from 'class-validator';

export class UserCreateLocalDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @MinLength(3)
  username: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(128)
  password: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  displayName?: string;
}
