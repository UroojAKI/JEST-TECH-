import { ApiPropertyOptional } from '@nestjs/swagger';
import { VehicleCategory } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { UpdateCustomerDto } from './update-customer.dto';

const trimOrUndefined = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};

const trimNullableString = ({ value }: { value: unknown }) => {
  if (value === null) return null;
  if (typeof value !== 'string') return value;
  return value.trim();
};

export class CustomerEditSectionDto extends UpdateCustomerDto {}

export class VehicleEditItemDto {
  @IsUUID()
  vehicleId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimNullableString)
  @IsString()
  registrationNumber?: string | null;

  @ApiPropertyOptional({ enum: VehicleCategory })
  @IsOptional()
  @IsEnum(VehicleCategory)
  category?: VehicleCategory;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimNullableString)
  @IsString()
  makeModel?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimNullableString)
  @IsString()
  fuelType?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimNullableString)
  @IsString()
  manufactureYearMonth?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimNullableString)
  @IsString()
  engineNumber?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimNullableString)
  @IsString()
  chassisNumber?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimNullableString)
  @IsString()
  rtoLocation?: string | null;
}

/**
 * Policy Details edits are strictly limited to Policy Number, Insurer, and Dates.
 * Financial / premium / IDV fields are intentionally excluded because they require
 * authoritative premium calculation.
 */
export class PolicyEditItemDto {
  @IsUUID()
  policyId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  policyNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  insurerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsDateString()
  endDate?: string;
}

export class CreateCustomerEditRequestDto {
  @ApiPropertyOptional({ type: CustomerEditSectionDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomerEditSectionDto)
  customer?: CustomerEditSectionDto;

  @ApiPropertyOptional({ type: [VehicleEditItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VehicleEditItemDto)
  vehicles?: VehicleEditItemDto[];

  @ApiPropertyOptional({ type: [PolicyEditItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PolicyEditItemDto)
  policies?: PolicyEditItemDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class RejectCustomerEditRequestDto {
  @IsString()
  @IsNotEmpty({ message: 'Rejection reason is required' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(500)
  rejectionReason: string;
}

export class ListCustomerEditRequestsQueryDto {
  @IsOptional()
  @IsString()
  status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;
}
