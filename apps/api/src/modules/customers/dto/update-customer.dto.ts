import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
} from 'class-validator';

export class UpdateCustomerDto {
  @ApiPropertyOptional({ description: 'Customer first name' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  firstName?: string;

  @ApiPropertyOptional({ description: 'Customer last name' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  lastName?: string;

  @ApiPropertyOptional({ description: '10-digit primary mobile number' })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const cleaned = value.replace(/\D/g, '');
    if (cleaned.length === 12 && cleaned.startsWith('91')) return cleaned.slice(2);
    if (cleaned.length === 11 && cleaned.startsWith('0')) return cleaned.slice(1);
    return cleaned || undefined;
  })
  @IsString()
  @Matches(/^[6-9]\d{9}$/, {
    message: 'Mobile must be a valid 10-digit Indian number starting with 6-9',
  })
  mobile?: string;

  @ApiPropertyOptional({ description: '10-digit alternative mobile number (pass empty string to clear)' })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (trimmed === '') return '';
    const cleaned = trimmed.replace(/\D/g, '');
    if (cleaned.length === 12 && cleaned.startsWith('91')) return cleaned.slice(2);
    if (cleaned.length === 11 && cleaned.startsWith('0')) return cleaned.slice(1);
    return cleaned;
  })
  @IsString()
  @Matches(/^$|^\d{10}$/, {
    message: 'Alternative mobile must be a valid 10-digit number',
  })
  alternatePhone?: string;

  @ApiPropertyOptional({ description: 'Customer email' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsEmail({}, { message: 'Invalid email address format' })
  email?: string;

  @ApiPropertyOptional({ description: 'PAN card number' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()?.toUpperCase()))
  @IsString()
  panNumber?: string;

  @ApiPropertyOptional({ description: '12-digit Aadhaar number' })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const cleaned = value.replace(/\D/g, '');
    return cleaned || undefined;
  })
  @IsString()
  aadhaarNumber?: string;

  @ApiPropertyOptional({ description: 'Street address line 1' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  addressLine1?: string;

  @ApiPropertyOptional({ description: 'Street address line 2' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  addressLine2?: string;

  @ApiPropertyOptional({ description: 'City' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  city?: string;

  @ApiPropertyOptional({ description: 'State' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  state?: string;

  @ApiPropertyOptional({ description: 'PIN code' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  pincode?: string;

  @ApiPropertyOptional({ description: 'VIP client status' })
  @IsOptional()
  @IsBoolean()
  isVip?: boolean;
}
