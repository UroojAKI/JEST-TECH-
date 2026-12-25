import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class MarkTaskLostDto {
  @ApiProperty({
    description: 'Mandatory reason why the renewal task was marked lost / cancelled',
    example: 'Lost To Competitor',
  })
  @IsString()
  @IsNotEmpty({ message: 'Lost renewal reason is mandatory' })
  reason: string;

  @ApiPropertyOptional({
    description: 'Name of the competitor insurer/broker if known',
    example: 'Digit Insurance',
  })
  @IsOptional()
  @IsString()
  competitorName?: string;

  @ApiPropertyOptional({
    description: 'Additional notes or context on the loss',
    example: 'Offered lower OD premium on comprehensive cover',
  })
  @IsOptional()
  @IsString()
  notes?: string;
}
