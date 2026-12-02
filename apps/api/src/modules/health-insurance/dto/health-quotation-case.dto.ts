import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  DocumentVerificationStatus,
  Gender,
  HealthDocumentType,
  HealthPlanCategory,
  HealthPolicyForm,
  InsuredRelation,
  NomineeRelation,
  ProposerOccupation,
} from '@prisma/client';
import { HealthIndemnityType, RoomRentCategory } from './health-plan-details.dto';

/**
 * Riders & Add-on Covers - Policy Form (iii), field 1.
 */
export enum HealthRider {
  CRITICAL_ILLNESS = 'CRITICAL_ILLNESS',
  PERSONAL_ACCIDENT = 'PERSONAL_ACCIDENT',
  HOSPITAL_CASH = 'HOSPITAL_CASH',
  OPD_COVER = 'OPD_COVER',
  MATERNITY_COVER = 'MATERNITY_COVER',
  ROOM_RENT_WAIVER = 'ROOM_RENT_WAIVER',
}

/**
 * One insured member - common fields 4-7 and 15-17.
 */
export class HealthInsuredMemberDto {
  @ApiPropertyOptional({ description: 'Pick an existing FamilyMember of the contact' })
  @IsOptional()
  @IsUUID()
  familyMemberId?: string;

  @ApiProperty({ example: 'Sneha' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName: string;

  @ApiPropertyOptional({ example: 'B' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  @ApiProperty({ enum: InsuredRelation, example: InsuredRelation.SELF })
  @IsEnum(InsuredRelation)
  relation: InsuredRelation;

  @ApiProperty({ example: '1990-05-14' })
  @IsDateString()
  dateOfBirth: string;

  @ApiProperty({ enum: Gender, example: Gender.FEMALE })
  @IsEnum(Gender)
  gender: Gender;

  @ApiPropertyOptional({ example: 162, description: 'Height in cm (optional)' })
  @IsOptional()
  @IsNumber()
  @Min(30)
  @Max(250)
  heightCm?: number;

  @ApiPropertyOptional({ example: 58, description: 'Weight in kg (optional)' })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(300)
  weightKg?: number;

  @ApiPropertyOptional({ example: 'None', description: 'Full disclosure (optional); use "None" if nothing to declare' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  preExistingDiseases?: string;

  @ApiPropertyOptional({ example: false, description: 'Smoker / Tobacco / Alcohol use (optional)' })
  @IsOptional()
  @IsBoolean()
  isSmoker?: boolean;
}

/** Common fields 9, 11, 12 - proposer KYC for Health (PAN / Aadhaar optional). */
export class ProposerKycDto {
  @ApiPropertyOptional({ example: 'sneha@example.com' })
  @IsOptional()
  @ValidateIf((o) => !!o.email)
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: 'ABCDE1234F' })
  @IsOptional()
  @ValidateIf((o) => !!o.panNumber)
  @Matches(/^[A-Z]{5}[0-9]{4}[A-Z]$/, { message: 'panNumber must be in format ABCDE1234F' })
  panNumber?: string;

  @ApiPropertyOptional({ example: '123412341234' })
  @IsOptional()
  @ValidateIf((o) => !!o.aadhaarNumber)
  @Matches(/^\d{12}$/, { message: 'aadhaarNumber must be exactly 12 digits' })
  aadhaarNumber?: string;
}

/** Policy Form (iii) - one selected rider with its own sum insured and premium. */
export class HealthRiderLineDto {
  @ApiProperty({ enum: HealthRider, example: HealthRider.HOSPITAL_CASH })
  @IsEnum(HealthRider)
  rider: HealthRider;

  @ApiProperty({ example: 100000, description: 'Rider sum insured (cannot exceed base sum insured)' })
  @IsNumber()
  @Min(1)
  sumInsured: number;

  @ApiProperty({ example: 2000 })
  @IsNumber()
  @Min(0)
  premium: number;
}

export class HealthAddressDto {
  @ApiProperty({ example: '12, MG Road' })
  @IsString()
  @IsNotEmpty()
  line1: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  line2?: string;

  @ApiProperty({ example: 'Bengaluru' })
  @IsString()
  @IsNotEmpty()
  city: string;

  @ApiProperty({ example: 'Karnataka' })
  @IsString()
  @IsNotEmpty()
  state: string;

  @ApiProperty({ example: '560001' })
  @IsString()
  @IsNotEmpty()
  pincode: string;
}
export class UpdateHealthAddressDto {
  @ApiPropertyOptional({ example: '12, MG Road' })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'line1 cannot be empty' })
  line1?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  line2?: string;

  @ApiPropertyOptional({ example: 'Bengaluru' })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'city cannot be empty' })
  city?: string;

  @ApiPropertyOptional({ example: 'Karnataka' })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'state cannot be empty' })
  state?: string;

  @ApiPropertyOptional({ example: '560001' })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: 'pincode cannot be empty' })
  pincode?: string;
}


/**
 * Creates one Health proposal (case). Quotes are added to it afterwards.
 */
export class CreateHealthQuotationCaseDto {
  @ApiProperty({ enum: HealthPlanCategory, example: HealthPlanCategory.FAMILY_FLOATER })
  @IsEnum(HealthPlanCategory)
  planCategory: HealthPlanCategory;

  @ApiProperty({ enum: HealthPolicyForm, example: HealthPolicyForm.NEW_POLICY })
  @IsEnum(HealthPolicyForm)
  policyForm: HealthPolicyForm;

  @ApiProperty({ description: 'Proposer contact ID' })
  @IsUUID()
  contactId: string;

  @ApiPropertyOptional({ description: 'Originating customer ID when launched from Customer 360' })
  @IsOptional()
  @IsUUID()
  customerId?: string;

  @ApiPropertyOptional({ description: 'Originating lead ID' })
  @IsOptional()
  @IsUUID()
  leadId?: string;

  @ApiPropertyOptional({ description: 'Assigned Agent profile ID; Back Office/Admin only' })
  @IsOptional()
  @IsUUID()
  agentId?: string;

  @ApiProperty({ enum: ProposerOccupation, example: ProposerOccupation.SALARIED })
  @IsEnum(ProposerOccupation)
  occupation: ProposerOccupation;

  @ApiPropertyOptional({ example: 1200000 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  annualIncome?: number;

  @ApiProperty({ type: HealthAddressDto })
  @ValidateNested()
  @Type(() => HealthAddressDto)
  address: HealthAddressDto;

  @ApiPropertyOptional({ example: 'Ravi B' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  nomineeName?: string;

  @ApiPropertyOptional({ enum: NomineeRelation, example: NomineeRelation.SPOUSE })
  @IsOptional()
  @IsEnum(NomineeRelation)
  nomineeRelation?: NomineeRelation;

  @ApiProperty({
    description:
      'Section A fields for the chosen planCategory. Validated per category - see health-plan-details.dto.ts',
    example: { planName: 'Optima Secure', uin: 'HDFHLIP23071V052223', sumInsured: 500000, roomRentCategory: 'NO_CAPPING' },
  })
  @IsObject()
  planDetails: Record<string, any>;

  @ApiPropertyOptional({
    description:
      'Policy Form (ii). Required for RENEWAL_PORTABILITY: renewalType, previousInsurerName, previousPolicyNumber, sumInsuredContinuation, cumulativeBonusPercent, claimInExpiringPolicy, waitingPeriodCredit (portability)',
  })
  @IsOptional()
  @IsObject()
  previousPolicySnapshot?: Record<string, any>;

  @ApiPropertyOptional({
    type: () => ProposerKycDto,
    description: 'Email / PAN / Aadhaar are mandatory for Health. Supply any that are missing on the contact.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProposerKycDto)
  proposerKyc?: ProposerKycDto;

  @ApiProperty({ type: [HealthInsuredMemberDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => HealthInsuredMemberDto)
  members: HealthInsuredMemberDto[];
}

/**
 * One insurer quote inside a Health case (Policy Forms i / ii / iii premium fields).
 * Several quotes can be added to the same case.
 */
export class AddHealthQuoteDto {
  @ApiPropertyOptional({ example: '3d694045-253a-4967-977f-5593f22e0bc7', description: 'Insurer master ID if known' })
  @IsOptional()
  @IsString()
  insurerId?: string;

  @ApiProperty({ example: 'HDFC ERGO' })
  @IsString()
  @IsNotEmpty()
  insurerName: string;

  @ApiProperty({ example: 'Optima Secure' })
  @IsString()
  @IsNotEmpty()
  planName: string;

  @ApiPropertyOptional({ example: 'HDFHLIP23071V052223', description: 'UIN as filed with IRDAI (optional for Personal Accident)' })
  @IsOptional()
  @IsString()
  uin?: string;

  @ApiProperty({ example: 500000 })
  @IsNumber()
  @Min(1)
  sumInsured: number;

  @ApiPropertyOptional({ enum: HealthIndemnityType, example: HealthIndemnityType.INDEMNITY })
  @IsOptional()
  @IsEnum(HealthIndemnityType)
  indemnityType?: HealthIndemnityType;

  @ApiPropertyOptional({ enum: RoomRentCategory, example: RoomRentCategory.SINGLE_PRIVATE_AC })
  @IsOptional()
  @IsEnum(RoomRentCategory)
  roomRentCategory?: RoomRentCategory;

  @ApiProperty({ example: 1, description: 'Policy tenure in years (1, 2 or 3)' })
  @IsInt()
  @Min(1)
  @Max(3)
  policyTenureYears: number;

  @ApiProperty({ example: 18000 })
  @IsNumber()
  @Min(0)
  basePremium: number;

  @ApiPropertyOptional({ example: 18, description: 'GST rate percentage (e.g. 18 for 18%, defaults to 18)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  gstPercent?: number;

  @ApiPropertyOptional({ type: [HealthRiderLineDto], description: 'Policy Form (iii) riders, one line each' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => HealthRiderLineDto)
  riders?: HealthRiderLineDto[];

  @ApiPropertyOptional({ example: 10, description: 'Voluntary co-payment %' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  coPaymentPercent?: number;

  @ApiProperty({ example: 15, description: 'Commission / discount percentage (D%) - mandatory per the PDF; send 0 if none' })
  @IsNumber()
  @Min(0)
  @Max(100)
  commissionPercent: number;

  @ApiPropertyOptional({ example: 10, description: 'Rider commission / discount % (defaults to commissionPercent)' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  riderCommissionPercent?: number;

  @ApiPropertyOptional({
    enum: ['INITIAL_30_DAYS', 'PED_2_4_YEARS', 'SPECIFIC_ILLNESS_1_2_YEARS'],
    example: 'INITIAL_30_DAYS',
    description: 'Required for New Policy quotes (Form i field 6)',
  })
  @IsOptional()
  @IsIn(['INITIAL_30_DAYS', 'PED_2_4_YEARS', 'SPECIFIC_ILLNESS_1_2_YEARS'])
  waitingPeriod?: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  medicalCheckupRequired?: boolean;

  @ApiPropertyOptional({ example: '2026-10-15' })
  @IsOptional()
  @IsDateString()
  policyStartDate?: string;
}

export class SelectHealthQuoteDto {
  @ApiProperty()
  @IsUUID()
  quotationId: string;
}

/**
 * Attach a file already uploaded via POST /documents/upload to a Health case,
 * optionally to one quote ("Keep Upload option after each Quote").
 */
export class AttachHealthDocumentDto {
  @ApiProperty({ description: 'Document ID returned by POST /documents/upload' })
  @IsUUID()
  documentId: string;

  @ApiProperty({ enum: HealthDocumentType, example: HealthDocumentType.QUOTE_DOCUMENT })
  @IsEnum(HealthDocumentType)
  documentType: HealthDocumentType;

  @ApiPropertyOptional({ description: 'Quote this file belongs to (required for QUOTE_DOCUMENT)' })
  @IsOptional()
  @IsUUID()
  quotationId?: string;
}

export class VerifyHealthDocumentDto {
  @ApiProperty({ enum: DocumentVerificationStatus, example: DocumentVerificationStatus.VERIFIED })
  @IsEnum(DocumentVerificationStatus)
  status: DocumentVerificationStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  rejectionReason?: string;
}

export class RecordHealthPaymentDto {
  @ApiPropertyOptional({ example: 12500, description: 'Amount paid in INR' })
  @IsOptional()
  @IsNumber()
  amount?: number;

  @ApiProperty({ example: 'UPI', description: 'Payment method (UPI, NEFT, RTGS, NET_BANKING, CREDIT_CARD, DEBIT_CARD, CHEQUE, CASH)' })
  @IsString()
  @IsNotEmpty()
  paymentMethod: string;

  @ApiPropertyOptional({ example: 'UPI123456789012', description: 'Transaction UTR, UPI reference number, Cheque number, or optional for Cash' })
  @IsOptional()
  @IsString()
  referenceNumber?: string;

  @ApiPropertyOptional({ enum: ['PAID', 'UNDER_PROCESS'], default: 'UNDER_PROCESS' })
  @IsOptional()
  @IsIn(['PAID', 'UNDER_PROCESS'])
  status?: 'PAID' | 'UNDER_PROCESS';

  @ApiPropertyOptional({ example: '2026-10-16T10:00:00.000Z' })
  @IsOptional()
  @IsDateString()
  paidAt?: string;

  @ApiPropertyOptional({ example: 'Customer paid via Google Pay' })
  @IsOptional()
  @IsString()
  notes?: string;
}

/**
 * Leftover entries that can be edited after proposal creation before policy issuance.
 */
export class UpdateHealthCaseLeftoverDetailsDto {
  @ApiPropertyOptional({ example: 'ABCDE1234F' })
  @IsOptional()
  @ValidateIf((o) => !!o.panNumber)
  @Matches(/^[A-Z]{5}[0-9]{4}[A-Z]$/, { message: 'panNumber must be in format ABCDE1234F' })
  panNumber?: string;

  @ApiPropertyOptional({ example: '123412341234' })
  @IsOptional()
  @ValidateIf((o) => !!o.aadhaarNumber)
  @Matches(/^\d{12}$/, { message: 'aadhaarNumber must be exactly 12 digits' })
  aadhaarNumber?: string;

  @ApiPropertyOptional({ example: 'user@example.com' })
  @IsOptional()
  @ValidateIf((o) => !!o.email)
  @IsEmail()
  email?: string;

  @ApiPropertyOptional({ example: '9876543210' })
  @IsOptional()
  @ValidateIf((o) => !!o.phone)
  @Matches(/^[6-9]\d{9}$/, { message: 'Phone number must be a valid 10-digit Indian mobile number' })
  phone?: string;

  @ApiPropertyOptional({ type: UpdateHealthAddressDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => UpdateHealthAddressDto)
  address?: UpdateHealthAddressDto;

  @ApiPropertyOptional({ example: 'Ravi B' })
  @IsOptional()
  @IsString()
  nomineeName?: string;

  @ApiPropertyOptional({ enum: NomineeRelation })
  @IsOptional()
  @IsEnum(NomineeRelation)
  nomineeRelation?: NomineeRelation;

  @ApiPropertyOptional({ enum: ProposerOccupation })
  @IsOptional()
  @IsEnum(ProposerOccupation)
  occupation?: ProposerOccupation;

  @ApiPropertyOptional({ example: 1200000 })
  @IsOptional()
  @IsNumber()
  annualIncome?: number;

  @ApiPropertyOptional({ description: 'Assigned agent profile ID' })
  @IsOptional()
  @IsUUID()
  agentId?: string;
}

