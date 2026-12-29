import { ApiProperty } from '@nestjs/swagger';

export class ScopeResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ type: [String] }) services!: string[];
  @ApiProperty({ type: [String] }) clientIds!: string[];
  @ApiProperty() createdAt!: Date;
}
