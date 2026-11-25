import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AppointeeRelation,
  Gender,
  LifeCaseStatus,
  LifePlanCategory,
  LifePolicyForm,
  LifePolicyType,
  NomineeRelation,
  PaymentTrackingStatus,
  PremiumPaymentFrequency,
  PremiumPaymentType,
  ProposerOccupation,
  ProposerRelation,
  SmokerStatus,
} from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';
import { LifeRiderInputDto } from './life-rider.dto';
import { SecondaryLifeAssuredDto } from './secondary-life-assured.dto';

export class ProposerKycDto {
  @ApiPropertyOptional({ example: 'ABCDE1234F' })
  @IsOptional()
  @IsString()
  panNumber?: string;

  @ApiPropertyOptional({ example: '123456789012' })
  @IsOptional()
  @IsString()
  aadhaarNumber?: string;

  @ApiPropertyOptional({ example: 'customer@example.com' })
  @IsOptional()
  @IsString()
  email?: string;
}

export class CreateLifeQuotationCaseDto {
  @ApiProperty({ description: 'Proposer Contact UUID', example: 'd3b07384-d113-4a11-b283-7c2807e7b6d1' })
  @IsUUID()
  contactId: string;

  @ApiPropertyOptional({ description: 'Optional associated Lead UUID' })
  @IsOptional()
  @IsUUID()
  leadId?: string;

  @ApiPropertyOptional({ description: 'Optional assigned Agent UUID (Admin/BackOffice override)' })
  @IsOptional()
  @IsUUID()
  agentId?: string;

  @ApiProperty({ enum: LifePlanCategory, description: 'One of the 8 IRDAI life plan categories' })
  @Transform(({ value }) => {
    if (!value) return value;
    const map: Record<string, LifePlanCategory> = {
      TERM_LIFE: LifePlanCategory.TERM_INSURANCE,
      TERM_WITH_ROP: LifePlanCategory.TERM_INSURANCE,
      ULIP: LifePlanCategory.INVESTMENT_PLANS,
      ENDOWMENT: LifePlanCategory.SAVINGS_PLANS,
      MONEY_BACK: LifePlanCategory.SAVINGS_PLANS,
      CHILD_PLAN: LifePlanCategory.CHILD_FUTURE,
      ANNUITY_PENSION: LifePlanCategory.ANNUITY,
    };
    return map[value] || value;
  })
  @IsEnum(LifePlanCategory)
  planCategory: LifePlanCategory;

  @ApiPropertyOptional({ enum: LifePolicyForm, default: LifePolicyForm.NEW_POLICY })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'RENEWAL_PORTABILITY') return LifePolicyForm.RENEWAL;
    return value;
  })
  @IsEnum(LifePolicyForm)
  policyForm?: LifePolicyForm;

  @ApiPropertyOptional({ enum: ProposerOccupation, description: 'Proposer occupation type' })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value) return value;
    const map: Record<string, ProposerOccupation> = {
      SELF_EMPLOYED_PROFESSIONAL: ProposerOccupation.SELF_EMPLOYED,
      BUSINESS_OWNER: ProposerOccupation.BUSINESS,
      AGRICULTURE: ProposerOccupation.SELF_EMPLOYED,
    };
    return map[value] || value;
  })
  @IsEnum(ProposerOccupation)
  occupation?: ProposerOccupation;

  @ApiPropertyOptional({ description: 'Proposer annual income in INR', example: 1200000 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  annualIncome?: number;

  @ApiPropertyOptional({ description: 'Proposer address snapshot' })
  @IsOptional()
  @IsObject()
  address?: Record<string, any>;

  @ApiPropertyOptional({ description: 'Optional KYC details to update on Contact record' })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProposerKycDto)
  proposerKyc?: ProposerKycDto;

  // Life Assured Underwriting Details
  @ApiPropertyOptional({ description: 'Whether the Life Assured is someone other than the proposer', default: false })
  @IsOptional()
  @IsBoolean()
  isLifeAssuredDifferent?: boolean;

  @ApiPropertyOptional({ enum: ProposerRelation, default: ProposerRelation.SELF })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'SIBLING') return ProposerRelation.OTHER;
    return value;
  })
  @IsEnum(ProposerRelation)
  proposerRelation?: ProposerRelation;

  @ApiPropertyOptional({ description: 'Life Assured full legal name if different from proposer' })
  @IsOptional()
  @IsString()
  lifeAssuredName?: string;

  @ApiPropertyOptional({ description: 'Life Assured date of birth (ISO-8601)' })
  @IsOptional()
  @IsDateString()
  lifeAssuredDob?: string;

  @ApiPropertyOptional({ enum: Gender, description: 'Life Assured gender' })
  @IsOptional()
  @IsEnum(Gender)
  lifeAssuredGender?: Gender;

  // Underwriting Mortality & Medical Details
  @ApiPropertyOptional({ enum: SmokerStatus, default: SmokerStatus.UNKNOWN })
  @IsOptional()
  @IsEnum(SmokerStatus)
  smokerStatus?: SmokerStatus;

  @ApiPropertyOptional({ description: 'Height in cm', example: 175 })
  @IsOptional()
  @IsNumber()
  @Min(50)
  heightCm?: number;

  @ApiPropertyOptional({ description: 'Weight in kg', example: 70 })
  @IsOptional()
  @IsNumber()
  @Min(10)
  weightKg?: number;

  @ApiPropertyOptional({ description: 'Occupation risk classification (e.g. CLASS_1, HAZARDOUS)' })
  @IsOptional()
  @IsString()
  occupationRiskCategory?: string;

  @ApiPropertyOptional({ description: 'Whether pre-existing illnesses exist', default: false })
  @IsOptional()
  @IsBoolean()
  hasPreExistingIllness?: boolean;

  @ApiPropertyOptional({ description: 'Details of medical history / pre-existing conditions' })
  @IsOptional()
  @IsString()
  medicalHistoryDetails?: string;

  // Joint-Life Annuity Underwriting (Category 1.7)
  @ApiPropertyOptional({ type: SecondaryLifeAssuredDto, description: 'Secondary Life details for Joint-Life Annuity' })
  @IsOptional()
  @ValidateNested()
  @Type(() => SecondaryLifeAssuredDto)
  secondaryLifeAssured?: SecondaryLifeAssuredDto;

  // Nominee & Minor Appointee
  @ApiPropertyOptional({ description: 'Nominee full legal name', example: 'Anita Sharma' })
  @IsOptional()
  @IsString()
  nomineeName?: string;

  @ApiPropertyOptional({ description: 'Nominee date of birth (ISO-8601)', example: '1995-08-20' })
  @IsOptional()
  @IsDateString()
  nomineeDob?: string;

  @ApiPropertyOptional({ enum: NomineeRelation, description: 'Nominee relation to Life Assured' })
  @IsOptional()
  @IsEnum(NomineeRelation)
  nomineeRelation?: NomineeRelation;

  @ApiPropertyOptional({ description: 'Appointee full name if nominee is a minor (< 18)' })
  @IsOptional()
  @IsString()
  appointeeName?: string;

  @ApiPropertyOptional({ description: 'Appointee date of birth (ISO-8601) - must be >= 18' })
  @IsOptional()
  @IsDateString()
  appointeeDob?: string;

  @ApiPropertyOptional({ enum: AppointeeRelation, description: 'Appointee relation to minor nominee' })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'PARENT') return AppointeeRelation.FATHER;
    if (value === 'UNCLE_AUNT') return AppointeeRelation.OTHER;
    return value;
  })
  @IsEnum(AppointeeRelation)
  appointeeRelation?: AppointeeRelation;

  // Category Specific Section A Details & Previous Policy
  @ApiPropertyOptional({ description: 'Category-specific parameters (Term, PPT, Fund, Annuity option, etc.)' })
  @IsOptional()
  @IsObject()
  categoryData?: Record<string, any>;

  @ApiPropertyOptional({ description: 'Previous life policy snapshot for renewals / portability' })
  @IsOptional()
  @IsObject()
  previousPolicySnapshot?: Record<string, any>;
}

export class UpdateLifeQuotationCaseDto {
  @ApiPropertyOptional({ description: 'Assigned agent profile ID' })
  @IsOptional()
  @IsUUID()
  agentId?: string;

  @ApiPropertyOptional({ description: 'Proposer first name' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  firstName?: string;

  @ApiPropertyOptional({ description: 'Proposer last name' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  lastName?: string;

  @ApiPropertyOptional({ description: 'Proposer mobile phone' })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return undefined;
    const cleaned = value.replace(/\D/g, '');
    const ten =
      cleaned.length === 12 && cleaned.startsWith('91')
        ? cleaned.slice(2)
        : cleaned.length === 11 && cleaned.startsWith('0')
          ? cleaned.slice(1)
          : cleaned;
    return /^[6-9]\d{9}$/.test(ten) ? ten : (ten.length >= 10 ? ten.slice(-10) : undefined);
  })
  @IsString()
  phone?: string;

  @ApiPropertyOptional({ description: 'Proposer email' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  email?: string;

  @ApiPropertyOptional({ description: 'Proposer PAN number' })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim().toUpperCase();
    return trimmed || undefined;
  })
  @IsString()
  panNumber?: string;

  @ApiPropertyOptional({ description: 'Proposer Aadhaar number' })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return undefined;
    const cleaned = value.replace(/\D/g, '');
    return cleaned || undefined;
  })
  @IsString()
  aadhaarNumber?: string;

  @ApiPropertyOptional({ enum: LifePlanCategory })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    const map: Record<string, LifePlanCategory> = {
      TERM_LIFE: LifePlanCategory.TERM_INSURANCE,
      TERM_WITH_ROP: LifePlanCategory.TERM_INSURANCE,
      ULIP: LifePlanCategory.INVESTMENT_PLANS,
      ENDOWMENT: LifePlanCategory.SAVINGS_PLANS,
      MONEY_BACK: LifePlanCategory.SAVINGS_PLANS,
      CHILD_PLAN: LifePlanCategory.CHILD_FUTURE,
      ANNUITY_PENSION: LifePlanCategory.ANNUITY,
      WHOLE_LIFE: LifePlanCategory.WHOLE_LIFE,
      TERM_INSURANCE: LifePlanCategory.TERM_INSURANCE,
      SAVINGS_PLANS: LifePlanCategory.SAVINGS_PLANS,
      INVESTMENT_PLANS: LifePlanCategory.INVESTMENT_PLANS,
      RETIREMENT_PENSION: LifePlanCategory.RETIREMENT_PENSION,
      CHILD_FUTURE: LifePlanCategory.CHILD_FUTURE,
      ANNUITY: LifePlanCategory.ANNUITY,
      GROUP_INSURANCE: LifePlanCategory.GROUP_INSURANCE,
    };
    return map[clean] || (Object.values(LifePlanCategory).includes(clean as any) ? (clean as LifePlanCategory) : undefined);
  })
  @IsEnum(LifePlanCategory)
  planCategory?: LifePlanCategory;

  @ApiPropertyOptional({ enum: LifePolicyForm, default: LifePolicyForm.NEW_POLICY })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    if (clean === 'RENEWAL_PORTABILITY') return LifePolicyForm.RENEWAL;
    return Object.values(LifePolicyForm).includes(clean as any) ? (clean as LifePolicyForm) : undefined;
  })
  @IsEnum(LifePolicyForm)
  policyForm?: LifePolicyForm;

  @ApiPropertyOptional({ enum: LifeCaseStatus })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    return Object.values(LifeCaseStatus).includes(clean as any) ? (clean as LifeCaseStatus) : undefined;
  })
  @IsEnum(LifeCaseStatus)
  status?: LifeCaseStatus;

  @ApiPropertyOptional({ enum: ProposerOccupation })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    const map: Record<string, ProposerOccupation> = {
      SELF_EMPLOYED_PROFESSIONAL: ProposerOccupation.SELF_EMPLOYED,
      BUSINESS_OWNER: ProposerOccupation.BUSINESS,
      AGRICULTURE: ProposerOccupation.SELF_EMPLOYED,
    };
    return map[clean] || (Object.values(ProposerOccupation).includes(clean as any) ? (clean as ProposerOccupation) : undefined);
  })
  @IsEnum(ProposerOccupation)
  occupation?: ProposerOccupation;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (value === '' || value === null || value === undefined ? undefined : isNaN(Number(value)) ? undefined : Number(value)))
  @IsNumber()
  @Min(0)
  annualIncome?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'object') return undefined;
    const hasAny = Object.values(value).some((v) => typeof v === 'string' && v.trim() !== '');
    return hasAny ? value : undefined;
  })
  @IsObject()
  address?: Record<string, any>;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (value === '' || value === null || value === undefined ? undefined : Boolean(value)))
  @IsBoolean()
  isLifeAssuredDifferent?: boolean;

  @ApiPropertyOptional({ enum: ProposerRelation })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    return Object.values(ProposerRelation).includes(clean as any) ? (clean as ProposerRelation) : undefined;
  })
  @IsEnum(ProposerRelation)
  proposerRelation?: ProposerRelation;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  lifeAssuredName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const d = new Date(value);
    return isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
  })
  @IsDateString()
  lifeAssuredDob?: string;

  @ApiPropertyOptional({ enum: Gender })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    return Object.values(Gender).includes(clean as any) ? (clean as Gender) : undefined;
  })
  @IsEnum(Gender)
  lifeAssuredGender?: Gender;

  @ApiPropertyOptional({ enum: SmokerStatus })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    return Object.values(SmokerStatus).includes(clean as any) ? (clean as SmokerStatus) : undefined;
  })
  @IsEnum(SmokerStatus)
  smokerStatus?: SmokerStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (value === '' || value === null || value === undefined ? undefined : isNaN(Number(value)) ? undefined : Number(value)))
  @IsNumber()
  heightCm?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (value === '' || value === null || value === undefined ? undefined : isNaN(Number(value)) ? undefined : Number(value)))
  @IsNumber()
  weightKg?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  occupationRiskCategory?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (value === '' || value === null || value === undefined ? undefined : Boolean(value)))
  @IsBoolean()
  hasPreExistingIllness?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  medicalHistoryDetails?: string;

  @ApiPropertyOptional({ type: SecondaryLifeAssuredDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SecondaryLifeAssuredDto)
  secondaryLifeAssured?: SecondaryLifeAssuredDto;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  nomineeName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const d = new Date(value);
    return isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
  })
  @IsDateString()
  nomineeDob?: string;

  @ApiPropertyOptional({ enum: NomineeRelation })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    return Object.values(NomineeRelation).includes(clean as any) ? (clean as NomineeRelation) : undefined;
  })
  @IsEnum(NomineeRelation)
  nomineeRelation?: NomineeRelation;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value?.trim()))
  @IsString()
  appointeeName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const d = new Date(value);
    return isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
  })
  @IsDateString()
  appointeeDob?: string;

  @ApiPropertyOptional({ enum: AppointeeRelation })
  @IsOptional()
  @Transform(({ value }) => {
    if (!value || typeof value !== 'string' || value.trim() === '') return undefined;
    const clean = value.trim();
    return Object.values(AppointeeRelation).includes(clean as any) ? (clean as AppointeeRelation) : undefined;
  })
  @IsEnum(AppointeeRelation)
  appointeeRelation?: AppointeeRelation;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  categoryData?: Record<string, any>;
}

export class AddLifeQuoteDto {
  @ApiProperty({ description: 'Insurer name', example: 'HDFC Life Insurance Co.' })
  @IsString()
  @IsNotEmpty()
  insurerName: string;

  @ApiPropertyOptional({ description: 'Insurer master UUID' })
  @IsOptional()
  @IsString()
  insurerId?: string;

  @ApiPropertyOptional({ description: 'Product plan code', example: 'CLICK2PROTECT_SUPER' })
  @IsOptional()
  @IsString()
  productCode?: string;

  @ApiProperty({ description: 'Sum insured / sum assured in INR', example: 10000000 })
  @IsNumber()
  @Min(10000)
  sumInsured: number;

  @ApiProperty({ description: 'Base plan premium before riders, GST, and discount', example: 18000 })
  @IsNumber()
  @Min(0)
  basePremium: number;

  @ApiPropertyOptional({ description: 'Customer discount on base plan', default: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  discountAmount?: number;

  @ApiProperty({ description: 'Policy term in years', example: 40 })
  @IsNumber()
  @Min(1)
  policyTermYears: number;

  @ApiProperty({ description: 'Premium paying term (PPT) in years', example: 10 })
  @IsNumber()
  @Min(1)
  premiumPayingTermYears: number;

  @ApiProperty({
    enum: LifePolicyType,
    description: 'Policy structure (individual/joint/group)',
    default: LifePolicyType.INDIVIDUAL_PURE_RISK,
  })
  @IsEnum(LifePolicyType)
  lifePolicyType: LifePolicyType;

  @ApiProperty({
    enum: PremiumPaymentType,
    description: 'Payment structure (regular/limited/single)',
    default: PremiumPaymentType.LIMITED_PAY,
  })
  @IsEnum(PremiumPaymentType)
  premiumPaymentType: PremiumPaymentType;

  @ApiProperty({
    enum: PremiumPaymentFrequency,
    description: 'Installment frequency',
    default: PremiumPaymentFrequency.ANNUAL,
  })
  @IsEnum(PremiumPaymentFrequency)
  premiumFrequency: PremiumPaymentFrequency;

  @ApiPropertyOptional({
    description: 'Brokerage commission percentage for base plan (agency revenue)',
    example: 25.0,
    default: 0.0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  brokeragePercent?: number;

  @ApiPropertyOptional({
    description: 'Line-item riders attached to this quotation',
    type: [LifeRiderInputDto],
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => LifeRiderInputDto)
  riders?: LifeRiderInputDto[];

  @ApiPropertyOptional({
    description: 'Specific plan category for this quotation (e.g. TERM_LIFE, ULIP, ENDOWMENT)',
  })
  @IsOptional()
  @IsString()
  planCategory?: string;

  @ApiPropertyOptional({ description: 'Additional underwriting or insurer quotation metadata' })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, any>;
}

export class SelectLifeQuoteDto {
  @ApiProperty({ description: 'Quotation UUID to select', example: 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d' })
  @IsUUID()
  quotationId: string;
}

export class RecordLifePaymentDto {
  @ApiPropertyOptional({ description: 'Quotation ID (optional for nested route, used when posting to case payment)' })
  @IsOptional()
  @IsString()
  quotationId?: string;

  @ApiPropertyOptional({ description: 'Payment amount; defaults to authoritative totalPremium' })
  @IsOptional()
  @IsNumber()
  amount?: number;

  @ApiPropertyOptional({ description: 'Payment reference / transaction number / UTR', example: 'HDFC982347102' })
  @IsOptional()
  @IsString()
  referenceNumber?: string;

  @ApiPropertyOptional({ description: 'Transaction reference alias (UI alternative to referenceNumber)', example: 'TXN-LIFE-123456' })
  @IsOptional()
  @IsString()
  transactionRef?: string;

  @ApiPropertyOptional({ description: 'Payment method (e.g. NET_BANKING, UPI, CHEQUE, DEBIT_CARD)', example: 'NET_BANKING' })
  @IsOptional()
  @IsString()
  paymentMethod?: string;

  @ApiPropertyOptional({
    enum: PaymentTrackingStatus,
    description: 'Target payment status. Agents can only submit UNDER_PROCESS. Back Office can verify PAID.',
  })
  @IsOptional()
  @IsEnum(PaymentTrackingStatus)
  status?: PaymentTrackingStatus;

  @ApiPropertyOptional({ description: 'Payment date (ISO-8601)' })
  @IsOptional()
  @IsDateString()
  paidAt?: string;

  @ApiPropertyOptional({ description: 'Payment reconciliation notes' })
  @IsOptional()
  @IsString()
  notes?: string;
}

export class LifeCaseFilterDto {
  @ApiPropertyOptional({ enum: LifePlanCategory })
  @IsOptional()
  @IsEnum(LifePlanCategory)
  planCategory?: LifePlanCategory;

  @ApiPropertyOptional({ enum: LifeCaseStatus })
  @IsOptional()
  @IsEnum(LifeCaseStatus)
  status?: LifeCaseStatus;

  @ApiPropertyOptional({ description: 'Search by caseCode, proposer name, phone or email' })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({ description: 'Filter by Lead UUID' })
  @IsOptional()
  @IsUUID()
  leadId?: string;

  @ApiPropertyOptional({ description: 'Filter by Contact UUID' })
  @IsOptional()
  @IsUUID()
  contactId?: string;
}

