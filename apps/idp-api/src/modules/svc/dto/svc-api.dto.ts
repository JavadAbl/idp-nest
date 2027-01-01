import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Allow } from 'class-validator';

export class SvcUserDto {
  @ApiProperty() id!: string;
  @ApiProperty() username!: string;
  @ApiProperty({ nullable: true }) email!: string | null;
  @ApiProperty({ nullable: true }) displayName!: string | null;
  @ApiProperty() source!: string;
  @ApiProperty() status!: string;
  @ApiProperty() adEnabled!: boolean;
  @ApiProperty() namespaceStatus!: string;
  @ApiProperty() effectiveStatus!: string;
  @ApiProperty() memberSince!: Date;
}

export class CatalogEntryDto {
  @ApiProperty() key!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty() controller!: string;
  @ApiProperty() action!: string;
  @ApiProperty() declaredAt!: Date;
}

export class UserClaimDto {
  @ApiProperty() claimKey!: string;
  @ApiProperty() grantedBy!: string;
  @ApiProperty({ enum: ['direct', 'role', 'group-claim', 'group-role'] }) sourceType!: string;
  @ApiProperty() sourceId!: string;
  @ApiProperty() sourceName!: string;
  @ApiProperty({ nullable: true }) reason!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class UserClaimsResponseDto {
  @ApiProperty() userId!: string;
  @ApiProperty() username!: string;
  @ApiProperty({ nullable: true }) displayName!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) namespaceStatus!: string | null;
  @ApiProperty({ type: [UserClaimDto] }) claims!: UserClaimDto[];
  @ApiProperty({ type: [String], description: 'Normalized direct grant pattern for this namespace' }) directClaims!: string[];
}

export class AssignRoleRequestDto {
  @Allow()
  @ApiProperty({ type: [String], example: ['user-id-1', 'user-id-2'] })
  userIds!: string[];

  @Allow()
  @ApiPropertyOptional({ example: 'provisioned by payroll' })
  reason?: string;
}

export class SkippedUserDto {
  @ApiProperty()
  userId!: string;

  @ApiProperty({ example: 'user is not related to this service' })
  reason!: string;
}

export class AssignRoleResponseDto {
  @ApiProperty()
  assigned!: number;

  @ApiProperty({ type: [String] })
  assignedIds!: string[];

  @ApiProperty({ type: [SkippedUserDto] })
  skipped!: SkippedUserDto[];
}

export class CreateUserRequestDto {
  @Allow()
  @ApiProperty()
  username!: string;

  @Allow()
  @ApiProperty({ minLength: 10, maxLength: 128, format: 'password' })
  password!: string;

  @Allow()
  @ApiPropertyOptional({ format: 'email' })
  email?: string;

  @Allow()
  @ApiPropertyOptional()
  displayName?: string;
}

export class CreateUserResponseDto {
  @ApiProperty()
  id!: string;
  @ApiProperty()
  username!: string;
  @ApiProperty({ nullable: true })
  email!: string | null;
  @ApiProperty({ nullable: true })
  displayName!: string | null;
  @ApiProperty()
  source!: string;
  @ApiProperty()
  status!: string;
  @ApiProperty({ type: [String] })
  namespaces!: string[];
}

export class ChangePasswordRequestDto {
  @Allow()
  @ApiProperty({ minLength: 10, maxLength: 128, format: 'password' })
  password!: string;
}

export class ChangePasswordResponseDto {
  @ApiProperty()
  userId!: string;
  @ApiProperty()
  passwordChanged!: boolean;
}

export class SetUserStatusRequestDto {
  @Allow()
  @ApiProperty({ enum: ['active', 'disabled'] })
  status!: 'active' | 'disabled';
}

export class SetUserStatusResponseDto {
  @ApiProperty()
  userId!: string;
  @ApiProperty()
  namespace!: string;
  @ApiProperty({ enum: ['active', 'disabled'] })
  status!: string;
}

export class SetUserClaimsRequestDto {
  @Allow()
  @ApiProperty({ type: [String], example: ['acme.orders.read'] })
  claims!: string[];
  @Allow()
  @ApiPropertyOptional({ type: [String], description: 'Current normalized pattern; rejects stale writes with 409' })
  expectedClaims?: string[];
}

export class SetUserClaimsResponseDto {
  @ApiProperty()
  userId!: string;
  @ApiProperty()
  namespace!: string;
  @ApiProperty({ type: [String] })
  claims!: string[];
  @ApiProperty({ type: [String] })
  added!: string[];
  @ApiProperty({ type: [String] })
  removed!: string[];
  @ApiProperty({ type: [String] })
  kept!: string[];
}

export class CreateRoleRequestDto {
  @Allow()
  @ApiProperty()
  name!: string;
  @Allow()
  @ApiProperty({ type: [String] })
  claimKeys!: string[];
  @Allow()
  @ApiPropertyOptional()
  description?: string;
}

export class UpdateRoleRequestDto {
  @Allow()
  @ApiPropertyOptional()
  name?: string;
  @Allow()
  @ApiPropertyOptional({ nullable: true })
  description?: string | null;
}

export class SetRoleClaimsRequestDto {
  @Allow()
  @ApiProperty({ type: [String], example: ['acme.orders.read'] })
  claimKeys!: string[];
  @Allow()
  @ApiPropertyOptional({ type: [String], description: 'Current normalized pattern; rejects stale writes with 409' })
  expectedClaims?: string[];
}

export class RoleResponseDto {
  @ApiProperty()
  id!: string;
  @ApiProperty()
  name!: string;
  @ApiProperty()
  namespace!: string;
  @ApiProperty({ nullable: true })
  description!: string | null;
  @ApiProperty({ type: [String] })
  claims!: string[];
  @ApiProperty()
  userCount!: number;
  @ApiProperty()
  createdAt!: Date;
  @ApiProperty()
  updatedAt!: Date;
}

