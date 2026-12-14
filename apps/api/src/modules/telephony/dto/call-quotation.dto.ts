import { IsEnum, IsOptional, IsString } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export enum QuotationCallTarget {
  CUSTOMER = 'CUSTOMER',
  AGENT = 'AGENT',
}

export class CallQuotationDto {
  @ApiProperty({ enum: QuotationCallTarget, example: QuotationCallTarget.CUSTOMER })
  @IsOptional()
  @IsEnum(QuotationCallTarget)
  target?: QuotationCallTarget;

  @ApiPropertyOptional({ description: 'Specific customer or agent phone number to dial' })
  @IsOptional()
  @IsString()
  phoneNumber?: string;
}
