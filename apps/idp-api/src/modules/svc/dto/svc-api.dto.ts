import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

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

export class SvcUsersPageDto {
  @ApiProperty() totalCount!: number;
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
  @ApiProperty({ type: [SvcUserDto] }) items!: SvcUserDto[];
}

export class CatalogEntryDto {
  @ApiProperty() key!: string;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty() controller!: string;
  @ApiProperty() action!: string;
  @ApiProperty() declaredAt!: Date;
}

export class CatalogResponseDto {
  @ApiProperty() namespace!: string;
  @ApiProperty() count!: number;
  @ApiProperty({ type: [CatalogEntryDto] }) entries!: CatalogEntryDto[];
}

export class UserClaimDto {
  @ApiProperty() claimKey!: string;
  @ApiProperty() grantedBy!: string;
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
}

export class AssignRoleRequestDto {
  @ApiProperty({ type: [String], example: ['user-id-1', 'user-id-2'] })
  userIds!: string[];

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
  @ApiProperty()
  username!: string;

  @ApiProperty({ minLength: 10, maxLength: 128, format: 'password' })
  password!: string;

  @ApiPropertyOptional({ format: 'email' })
  email?: string;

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
  @ApiProperty({ type: [String], example: ['acme.orders.read'] })
  claims!: string[];
}

export class SetUserClaimsResponseDto {
  @ApiProperty()
  userId!: string;
  @ApiProperty({ type: [String] })
  added!: string[];
  @ApiProperty({ type: [String] })
  removed!: string[];
  @ApiProperty({ type: [String] })
  kept!: string[];
}

export class CreateRoleRequestDto {
  @ApiProperty()
  name!: string;
  @ApiProperty({ type: [String] })
  claimKeys!: string[];
  @ApiPropertyOptional()
  description?: string;
}

export class UpdateRoleRequestDto {
  @ApiPropertyOptional()
  name?: string;
  @ApiPropertyOptional({ nullable: true })
  description?: string | null;
  @ApiPropertyOptional({ type: [String] })
  claimKeys?: string[];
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

