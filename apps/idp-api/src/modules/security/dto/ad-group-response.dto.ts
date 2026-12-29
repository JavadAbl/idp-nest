import { ApiProperty } from '@nestjs/swagger';

export class AdGroupRoleResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() namespace!: string;
}

export class AdGroupResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() groupKey!: string;
  @ApiProperty() groupName!: string;
  @ApiProperty({ enum: ['ad', 'local'] }) source!: 'ad' | 'local';
  @ApiProperty({ enum: ['active', 'disabled'] }) status!: 'active' | 'disabled';
  @ApiProperty({ type: [String] }) namespaces!: string[];
  @ApiProperty({ type: [AdGroupRoleResponseDto] }) roles!: AdGroupRoleResponseDto[];
  @ApiProperty({ type: [String] }) claims!: string[];
  @ApiProperty() memberCount!: number;
  @ApiProperty() updatedAt!: Date;
}
