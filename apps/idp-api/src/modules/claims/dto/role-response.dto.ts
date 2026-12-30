import { ApiProperty } from '@nestjs/swagger';

export class RoleResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() namespace!: string;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ type: [String] }) claims!: string[];
  @ApiProperty() userCount!: number;
  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}
