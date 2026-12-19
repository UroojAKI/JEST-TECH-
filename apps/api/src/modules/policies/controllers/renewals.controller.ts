import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  UseGuards,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { RoleType } from '@prisma/client';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/decorators/current-user.decorator';
import { PrismaService } from '../../../database/prisma.service';
import { ScopeResolver } from '../../../common/services/scope-resolver.service';
import { NumberingEngineService } from '../../administration/services/numbering-engine/numbering-engine.service';
import { RenewalEngineService } from '../services/renewal-engine.service';
import { PolicyAddressResolverService } from '../services/policy-address-resolver.service';
import { MarkTaskLostDto } from '../dto/mark-task-lost.dto';
import { MotorCalculationService } from '../../motor/services/motor-calculation.service';
import {
  extractPreviousPricingBreakdown,
  hasNcbDisqualifyingClaim,
  normalizeMotorPolicyType,
  resolveCanonicalCustomerIdentity,
  resolveCanonicalRenewalRecord,
  resolveRenewalDates,
  resolveRenewalProductType,
} from '../utils/renewal-record-resolver';

@ApiTags('Renewals')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('renewals')
export class RenewalsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scopeResolver: ScopeResolver,
    private readonly numberingEngine: NumberingEngineService,
    private readonly renewalEngine: RenewalEngineService,
    private readonly motorCalculationService: MotorCalculationService,
    @Optional() private readonly policyAddressResolver?: PolicyAddressResolverService,
  ) {}

  @Get('tasks')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'Get paginated renewal tasks scoped by tenancy and role (deduplicated per policy by default)',
  })
  async getRenewalTasks(
    @Query('urgencyDays') urgencyDays?: number,
    @Query('status') status?: string,
    @Query('page') page?: number,
    @Query('limit') limit?: number,
    @Query('groupByPolicy') groupByPolicy?: string,
    @CurrentUser() user?: RequestUser,
  ) {
    const p = Math.max(1, Number(page) || 1);
    const l = Math.min(100, Math.max(1, Number(limit) || 20));
    const skip = (p - 1) * l;
    const shouldGroupByPolicy = groupByPolicy !== 'false';

    const scopedFilter = this.scopeResolver.resolveScopeFilter(
      user as any,
      'RENEWAL_TASK',
    );

    let dueDateFilter: any = {};
    if (urgencyDays !== undefined && !isNaN(Number(urgencyDays))) {
      const targetDate = new Date();
      targetDate.setDate(targetDate.getDate() + Number(urgencyDays));
      dueDateFilter = { dueDate: { lte: targetDate } };
    }

    const effectiveCompanyId = user?.companyId || (user as any)?.organizationId;
    const where: any = {
      ...(effectiveCompanyId ? { policy: { companyId: effectiveCompanyId } } : {}),
      ...scopedFilter,
      ...(status && status !== 'ALL' ? { status } : {}),
      ...dueDateFilter,
    };

    const rawItems = await this.prisma.renewalTask.findMany({
      where,
      ...(shouldGroupByPolicy ? {} : { skip, take: l }),
      include: {
        policy: {
          include: {
            contact: { include: { customer: true } },
            customer: true,
            vehicle: true,
            insurerDetail: true,
            quotation: { include: { healthCase: true, lifeCase: true } },
          },
        },
      },
      orderBy: { dueDate: 'asc' },
    });

    const mapTask = (task: any, taskCount?: number, offsets?: number[]) => {
      const dates = task.policy
        ? resolveRenewalDates(task.policy, task.offsetDays ?? 30)
        : null;
      return {
        ...task,
        ...(taskCount !== undefined ? { taskCount, offsets } : {}),
        canonical: task.policy ? resolveCanonicalRenewalRecord(task.policy, dates?.policyExpiryDate) : null,
        renewalDates: dates
          ? {
              policyExpiryDate: dates.policyExpiryDate.toISOString(),
              expiryComponent: dates.expiryComponent,
              odExpiryDate: dates.odExpiryDate?.toISOString() || null,
              tpExpiryDate: dates.tpExpiryDate?.toISOString() || null,
              isBundledMultiYearTp: dates.isBundledMultiYearTp,
              reminderDispatchDate: dates.reminderDispatchDate.toISOString(),
              agentFollowUpDeadline: (task.dueDate ? new Date(task.dueDate) : dates.agentFollowUpDeadline).toISOString(),
              quotationDeadline: dates.quotationDeadline.toISOString(),
              offsetDays: dates.offsetDays,
            }
          : null,
      };
    };

    if (!shouldGroupByPolicy) {
      const total = await this.prisma.renewalTask.count({ where });
      return {
        items: rawItems.map((task) => mapTask(task)),
        meta: {
          page: p,
          limit: l,
          total,
          totalPages: Math.ceil(total / l) || 1,
          groupedByPolicy: false,
        },
      };
    }

    // R-07 FIX: Group multiple offset tasks into one renewal case per policy
    const grouped = new Map<string, { representative: any; offsets: number[]; count: number }>();
    for (const task of rawItems) {
      const key = task.policyId;
      const existing = grouped.get(key);
      if (!existing) {
        grouped.set(key, {
          representative: task,
          offsets: [task.offsetDays ?? 30],
          count: 1,
        });
      } else {
        existing.count++;
        existing.offsets.push(task.offsetDays ?? 30);
        // Prefer canonical offset 30 as representative when available
        if (task.offsetDays === 30 && existing.representative.offsetDays !== 30) {
          existing.representative = task;
        }
      }
    }

    const allGroupedItems = Array.from(grouped.values()).map(({ representative, offsets, count }) =>
      mapTask(representative, count, Array.from(new Set(offsets)).sort((a, b) => b - a)),
    );
    const total = allGroupedItems.length;
    const pagedItems = allGroupedItems.slice(skip, skip + l);

    return {
      items: pagedItems,
      meta: {
        page: p,
        limit: l,
        total,
        totalPages: Math.ceil(total / l) || 1,
        groupedByPolicy: true,
      },
    };
  }

  @Get('policies/:policyId/quote-prefill')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Get policy data prefilled for renewal quotation with precedence' })
  async getRenewalQuotePrefill(
    @Param('policyId') policyId: string,
    @CurrentUser() user: RequestUser,
  ) {
    const effectiveCompanyId = user?.companyId || (user as any)?.organizationId;
    const scopedFilter = this.scopeResolver.resolveScopeFilter(
      user as any,
      'POLICY',
    );
    const policy = await this.prisma.policy.findFirst({
      where: {
        AND: [
          {
            OR: [
              { id: policyId },
              { policyNumber: policyId },
              { actualPolicyNumber: policyId },
            ],
          },
          ...(effectiveCompanyId ? [{ companyId: effectiveCompanyId }] : []),
          ...(scopedFilter && Object.keys(scopedFilter).length > 0 ? [scopedFilter] : []),
        ],
      },
      include: {
        contact: { include: { customer: true } },
        customer: true,
        vehicle: true,
        quotation: { include: { healthCase: true, lifeCase: true } },
        insurerDetail: true,
        endorsements: {
          where: { status: 'APPROVED' },
          orderBy: { effectiveDate: 'asc' }, // oldest to newest so newest overwrites
        },
        claims: {
          where: { status: { not: 'REJECTED' } },
        },
      },
    });

    if (!policy) {
      throw new NotFoundException(`Policy with ID ${policyId} not found or access denied`);
    }

    const warnings: string[] = [];

    // Precedence rule: Approved Endorsement -> Current Policy / Current Vehicle / Current Contact -> Previous Quotation
    const mergedEndorsementChanges: Record<string, any> = {};
    for (const end of policy.endorsements) {
      const changes =
        (end.validatedChanges as Record<string, any>) ||
        (end.requestedChanges as Record<string, any>) ||
        {};
      Object.assign(mergedEndorsementChanges, changes);
    }

    // Contact & Customer canonical identity (Policy -> Proposer -> Customer -> Contact -> Migrated Customer)
    const canonicalIdentity = resolveCanonicalCustomerIdentity(policy);
    const addressResolution = this.policyAddressResolver
      ? this.policyAddressResolver.resolvePolicyAddressFromRecord(policy)
      : PolicyAddressResolverService.resolvePolicyAddressFromRecord(policy);
    if (!addressResolution.postalEligible) {
      warnings.push(
        `Customer address is not eligible for postal dispatch: ${addressResolution.postalIneligibleReasons.join('; ')}`,
      );
    }
    const canonicalNameParts = canonicalIdentity.customerName
      ? canonicalIdentity.customerName.split(/\s+/)
      : [];
    const fallbackFirstName = canonicalNameParts[0] || '';
    const fallbackLastName = canonicalNameParts.slice(1).join(' ');

    const customer = {
      contactId: canonicalIdentity.contactId,
      customerId: canonicalIdentity.customerId,
      firstName:
        mergedEndorsementChanges.firstName ||
        policy.customer?.firstName ||
        policy.contact?.firstName ||
        policy.contact?.customer?.firstName ||
        fallbackFirstName,
      lastName:
        mergedEndorsementChanges.lastName ??
        (policy.customer?.lastName ||
          policy.contact?.lastName ||
          policy.contact?.customer?.lastName ||
          fallbackLastName),
      email:
        mergedEndorsementChanges.email ||
        canonicalIdentity.customerEmail ||
        '',
      phone:
        mergedEndorsementChanges.phone ||
        canonicalIdentity.customerPhone ||
        '',
      alternatePhone:
        mergedEndorsementChanges.alternatePhone ||
        canonicalIdentity.customerAlternatePhone ||
        '',
      address:
        mergedEndorsementChanges.address ||
        addressResolution.address.addressLine1 ||
        '',
      city:
        mergedEndorsementChanges.city ||
        addressResolution.address.city ||
        '',
      state:
        mergedEndorsementChanges.state ||
        addressResolution.address.state ||
        '',
      pincode:
        mergedEndorsementChanges.pincode ||
        addressResolution.address.pincode ||
        '',
    };

    // Vehicle details
    const categorySpecificData = {
      ...((policy.vehicle?.categorySpecificData as any) || {}),
      ...(mergedEndorsementChanges.categorySpecificData || {}),
    };
    const vehicleMeta = (policy.motorMetadata as Record<string, any>) || {};
    const vehicleMetaDetails = (vehicleMeta.vehicleDetails as Record<string, any>) || {};

    const vehicle = {
      vehicleId: policy.vehicleId || policy.quotation?.vehicleId || null,
      registrationNumber:
        mergedEndorsementChanges.registrationNumber ||
        policy.vehicle?.registrationNumber ||
        policy.quotation?.registrationNumber ||
        vehicleMeta.registrationNumber ||
        vehicleMetaDetails.registrationNumber ||
        '',
      vehicleCategory:
        mergedEndorsementChanges.category ||
        policy.vehicleCategory ||
        policy.vehicle?.category ||
        policy.quotation?.vehicleCategory ||
        vehicleMeta.vehicleCategory ||
        vehicleMetaDetails.vehicleCategory ||
        'PRIVATE_CAR',
      makeModel:
        mergedEndorsementChanges.makeModel ||
        policy.vehicle?.makeModel ||
        vehicleMeta.makeModel ||
        vehicleMetaDetails.makeModel ||
        policy.quotation?.title ||
        '',
      engineNumber:
        mergedEndorsementChanges.engineNumber ||
        policy.vehicle?.engineNumber ||
        vehicleMeta.engineNumber ||
        vehicleMetaDetails.engineNumber ||
        '',
      chassisNumber:
        mergedEndorsementChanges.chassisNumber ||
        policy.vehicle?.chassisNumber ||
        vehicleMeta.chassisNumber ||
        vehicleMetaDetails.chassisNumber ||
        '',
      fuelType:
        mergedEndorsementChanges.fuelType ||
        policy.vehicle?.fuelType ||
        vehicleMeta.fuelType ||
        vehicleMetaDetails.fuelType ||
        '',
      rtoLocation:
        mergedEndorsementChanges.rtoLocation ||
        policy.vehicle?.rtoLocation ||
        vehicleMeta.rtoLocation ||
        vehicleMetaDetails.rtoLocation ||
        '',
      manufactureYearMonth:
        mergedEndorsementChanges.manufactureYearMonth ||
        policy.vehicle?.manufactureYearMonth ||
        vehicleMeta.manufactureYearMonth ||
        vehicleMetaDetails.manufactureYearMonth ||
        '',
      trailerCount:
        categorySpecificData.trailerCount !== undefined
          ? Number(categorySpecificData.trailerCount)
          : undefined,
      categorySpecificData,
    };

    // Insurer details
    const insurerName =
      policy.insurerNameSnapshot ||
      (policy.insurerDetail?.submissionPayload as any)?.insurerName ||
      policy.quotation?.insurerName ||
      policy.activeTpInsurer ||
      (policy.motorMetadata as any)?.insurerName ||
      (policy.quotation?.motorMetadata as any)?.insurerName ||
      null;

    const insurerId =
      (policy.insurerDetail?.submissionPayload as any)?.insurerId ||
      policy.quotation?.insurerId ||
      null;

    if (!insurerName) {
      warnings.push('Previous insurer name is missing on the policy record. Please select insurer manually.');
    }

    // R-34 FIX: Single authoritative claim-eligibility rule (excludes REJECTED/CANCELLED/WITHDRAWN)
    const hasClaims = hasNcbDisqualifyingClaim(policy.claims);

    // Previous NCB and Renewal NCB
    const vehiclePolicyDetails = (vehicleMeta.policyDetails as Record<string, any>) || {};
    const vehicleCalcInputs = (vehiclePolicyDetails.calculatedResult?.inputs as Record<string, any>) || {};
    const vehiclePrevPolicy = (vehicleMeta.previousPolicyDetails as Record<string, any>) || {};
    const quoteMeta = (policy.quotation?.motorMetadata as Record<string, any>) || {};
    const quotePolicyDetails = (quoteMeta.policyDetails as Record<string, any>) || {};
    const quoteCalcInputs = (quotePolicyDetails.calculatedResult?.inputs as Record<string, any>) || {};
    const quotePrevPolicy = (quoteMeta.previousPolicyDetails as Record<string, any>) || {};
    const quoteSnapshotInputs = ((policy.quotation as any)?.calculationSnapshot?.inputs as Record<string, any>) || {};

    let prevNcb = 0;
    if (mergedEndorsementChanges.ncbPercentage !== undefined && mergedEndorsementChanges.ncbPercentage !== null) {
      prevNcb = Number(mergedEndorsementChanges.ncbPercentage) || 0;
    } else {
      const candidates = [
        vehiclePolicyDetails.ncbPercentage,
        vehicleCalcInputs.ncbPercent,
        vehicleCalcInputs.effectiveNcb,
        quotePolicyDetails.ncbPercentage,
        quoteCalcInputs.ncbPercent,
        quoteCalcInputs.effectiveNcb,
        quoteSnapshotInputs.ncbPercent,
        quoteSnapshotInputs.effectiveNcb,
        policy.quotation?.ncbPercentage,
        vehicleMeta.ruleResult?.ncb,
        vehicleMeta.ruleResult?.eligibleNcb,
        quoteMeta.ruleResult?.ncb,
        quoteMeta.ruleResult?.eligibleNcb,
        vehiclePrevPolicy.eligibleNcbPercentage,
        quotePrevPolicy.eligibleNcbPercentage,
      ];
      for (const c of candidates) {
        const num = Number(c);
        if (!isNaN(num) && num > 0) {
          prevNcb = num;
          break;
        }
      }
    }
    const normalizedPolicyType = normalizeMotorPolicyType(
      mergedEndorsementChanges.policyType || policy.policyType || policy.quotation?.policyType,
    );
    const renewalNcb =
      normalizedPolicyType === 'THIRD_PARTY_ONLY'
        ? null
        : hasClaims
          ? 0
          : this.renewalEngine.calculateNextNCBSlab(prevNcb);

    const previousPricingBreakdown = extractPreviousPricingBreakdown(policy);

    // Sum Insured / IDV (R-35: no silent age-1 default or fabricated 10% reduction for >5yr vehicles)
    const expiringIdv =
      Number(mergedEndorsementChanges.idv || policy.quotation?.sumInsured || (policy.motorMetadata as any)?.idv) || null;

    let suggestedIdv: number | null = null;
    let depreciationPercentage: number | null = null;
    let idvBasis:
      | 'IRDAI_GR8_STATUTORY'
      | 'REQUIRES_MUTUALLY_AGREED_IDV'
      | 'MISSING_VEHICLE_YEAR'
      | 'MISSING_EXPIRING_IDV' = 'MISSING_EXPIRING_IDV';
    let requiresMutuallyAgreedIdv = false;

    if (expiringIdv && expiringIdv > 0) {
      let regYear: number | null = null;
      if (policy.vehicle?.dateOfRegistration) {
        const d = new Date(policy.vehicle.dateOfRegistration);
        if (!isNaN(d.getTime())) regYear = d.getFullYear();
      }
      if (!regYear && policy.vehicle?.manufactureYearMonth) {
        const m = String(policy.vehicle.manufactureYearMonth).match(/\b(19\d{2}|20\d{2})\b/);
        if (m) regYear = parseInt(m[1], 10);
      }
      if (!regYear && (policy.motorMetadata as any)?.manufacturingYear) {
        regYear = Number((policy.motorMetadata as any).manufacturingYear) || null;
      }
      if (!regYear && (policy.motorMetadata as any)?.registrationYear) {
        regYear = Number((policy.motorMetadata as any).registrationYear) || null;
      }

      if (!regYear || regYear < 1900 || regYear > new Date().getFullYear()) {
        idvBasis = 'MISSING_VEHICLE_YEAR';
        warnings.push(
          'Vehicle registration/manufacture year is missing; renewal IDV depreciation cannot be calculated automatically. Please verify vehicle year or enter an agreed IDV.',
        );
      } else {
        const currentYear = new Date().getFullYear();
        const vehicleAgeYears = Math.max(1, currentYear - regYear);

        try {
          const idvCalc = this.renewalEngine.calculateRevisedIdv(expiringIdv, vehicleAgeYears);
          suggestedIdv = idvCalc.revisedIdv;
          depreciationPercentage = idvCalc.depreciationPercentage;
          idvBasis = 'IRDAI_GR8_STATUTORY';
        } catch {
          // R-35 FIX: Older than 5 years requires an explicit mutually agreed IDV — do NOT fabricate a 10% reduction.
          suggestedIdv = null;
          depreciationPercentage = null;
          idvBasis = 'REQUIRES_MUTUALLY_AGREED_IDV';
          requiresMutuallyAgreedIdv = true;
          warnings.push(
            'Vehicle is older than 5 years: statutory depreciation schedule does not apply automatically. Please enter an explicitly agreed IDV.',
          );
        }
      }
    } else {
      warnings.push('Expiring policy has no Sum Insured/IDV recorded. Please enter IDV manually.');
    }

    // R-37 FIX: Preserve authoritative effective expiry and separate OD/TP component dates & tenure.
    const renewalDates = resolveRenewalDates(policy, 30);
    const productType = resolveRenewalProductType(policy);
    const previousPolicyTenure =
      typeof policy.quotation?.policyTenure === 'number' && policy.quotation.policyTenure > 0
        ? policy.quotation.policyTenure
        : null;

    return {
      success: true,
      prefill: {
        policyId: policy.id,
        policyNumber: policy.actualPolicyNumber || policy.policyNumber,
        productType,
        policyType: normalizedPolicyType,
        policyTenure: previousPolicyTenure,
        expiryDate: renewalDates.policyExpiryDate,
        policyExpiryDate: policy.expiryDate || null,
        expiryComponent: renewalDates.expiryComponent,
        odExpiryDate: renewalDates.odExpiryDate || null,
        tpExpiryDate: renewalDates.tpExpiryDate || null,
        isBundledMultiYearTp: renewalDates.isBundledMultiYearTp,
        activeTp:
          policy.activeTpPolicyNumber || policy.activeTpInsurer || policy.activeTpExpiryDate
            ? {
                insurer: policy.activeTpInsurer || null,
                policyNumber: policy.activeTpPolicyNumber || null,
                startDate: policy.tpStartDate || null,
                expiryDate: policy.activeTpExpiryDate || policy.tpExpiryDate || null,
              }
            : null,
        insurer: {
          insurerId,
          insurerName,
        },
        customer,
        addressResolution: {
          ...addressResolution,
          addressCapturedAt: addressResolution.addressCapturedAt?.toISOString() || null,
          issuedPolicySnapshot: addressResolution.issuedPolicySnapshot
            ? {
                ...addressResolution.issuedPolicySnapshot,
                capturedAt: addressResolution.issuedPolicySnapshot.capturedAt?.toISOString() || null,
              }
            : null,
          verificationMetadata: addressResolution.verificationMetadata
            ? {
                ...addressResolution.verificationMetadata,
                verifiedAt: addressResolution.verificationMetadata.verifiedAt?.toISOString() || null,
              }
            : null,
        },
        vehicle,
        pricing: {
          expiringIdv,
          suggestedIdv,
          depreciationPercentage,
          idvBasis,
          requiresMutuallyAgreedIdv,
          previousNcb: prevNcb,
          renewalNcb,
          hasClaims,
          previousPricingBreakdown,
        },
        precedenceApplied: {
          approvedEndorsementCount: policy.endorsements.length,
          endorsementTypes: policy.endorsements.map((e) => e.type),
          overridesFromEndorsements: Object.keys(mergedEndorsementChanges),
        },
        warnings,
      },
    };
  }

  @Get('policies/:policyId/address')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'Resolve authoritative policy address and postal eligibility without mutating issuance snapshot',
  })
  async getRenewalPolicyAddress(
    @Param('policyId') policyId: string,
    @CurrentUser() user: RequestUser,
  ) {
    const effectiveCompanyId = user?.companyId || (user as any)?.organizationId;
    const scopedFilter = this.scopeResolver.resolveScopeFilter(
      user as any,
      'POLICY',
    );
    const policy = await this.prisma.policy.findFirst({
      where: {
        AND: [
          {
            OR: [
              { id: policyId },
              { policyNumber: policyId },
              { actualPolicyNumber: policyId },
            ],
          },
          ...(effectiveCompanyId ? [{ companyId: effectiveCompanyId }] : []),
          ...(scopedFilter && Object.keys(scopedFilter).length > 0 ? [scopedFilter] : []),
        ],
      },
      include: {
        contact: { include: { customer: true } },
        customer: true,
        quotation: { include: { lifeCase: true } },
      },
    });

    if (!policy) {
      throw new NotFoundException(`Policy with ID ${policyId} not found or access denied`);
    }

    const addressResolution = this.policyAddressResolver
      ? this.policyAddressResolver.resolvePolicyAddressFromRecord(policy)
      : PolicyAddressResolverService.resolvePolicyAddressFromRecord(policy);

    return {
      success: true,
      policyId: policy.id,
      policyNumber: policy.actualPolicyNumber || policy.policyNumber,
      addressResolution: {
        ...addressResolution,
        addressCapturedAt: addressResolution.addressCapturedAt?.toISOString() || null,
        issuedPolicySnapshot: addressResolution.issuedPolicySnapshot
          ? {
              ...addressResolution.issuedPolicySnapshot,
              capturedAt: addressResolution.issuedPolicySnapshot.capturedAt?.toISOString() || null,
            }
          : null,
        verificationMetadata: addressResolution.verificationMetadata
          ? {
              ...addressResolution.verificationMetadata,
              verifiedAt: addressResolution.verificationMetadata.verifiedAt?.toISOString() || null,
            }
          : null,
      },
    };
  }

  @Post('tasks/:id/quote')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Create renewal quote linked to policy and task' })
  async createRenewalQuote(
    @Param('id') taskId: string,
    @CurrentUser() user: RequestUser,
    @Body() body?: { agreedIdv?: number },
  ) {
    // R-16 FIX: Enforce tenant and role authorization in the WHERE clause BEFORE hydrating related data
    const effectiveCompanyId = user?.companyId || (user as any)?.organizationId;
    const scopedFilter = this.scopeResolver.resolveScopeFilter(
      user as any,
      'RENEWAL_TASK',
    );
    const task = await this.prisma.renewalTask.findFirst({
      where: {
        AND: [
          { id: taskId },
          ...(effectiveCompanyId ? [{ policy: { companyId: effectiveCompanyId } }] : []),
          ...(scopedFilter && Object.keys(scopedFilter).length > 0 ? [scopedFilter] : []),
        ],
      },
      include: {
        policy: {
          include: {
            quotation: true,
            contact: true,
            vehicle: true,
            insurerDetail: true,
            endorsements: { where: { status: 'APPROVED' } },
            claims: { where: { status: { not: 'REJECTED' } } },
          },
        },
      },
    });
    if (!task) {
      throw new NotFoundException(`Renewal task with ID ${taskId} not found or access denied`);
    }

    // R-33 FIX: Reject Health/Life policies from the Motor renewal quote workflow.
    const productType = resolveRenewalProductType(task.policy);
    if (productType !== 'MOTOR') {
      throw new BadRequestException({
        code: 'PRODUCT_SPECIFIC_RENEWAL_WORKFLOW_REQUIRED',
        message: `${productType} renewal quotes cannot be created through the Motor renewal calculation endpoint. Use the dedicated ${productType} quotation workflow.`,
        productType,
      });
    }

    // R-14 FIX: Idempotent check — return existing active renewal quotation if already quoted
    if (typeof this.prisma.quotation?.findFirst === 'function') {
      const existingActiveRenewalQuote = await this.prisma.quotation.findFirst({
        where: {
          companyId: task.policy.companyId,
          renewalOfPolicyId: task.policy.id,
          deletedAt: null,
          status: { in: ['DRAFT', 'SENT', 'ACCEPTED', 'CONVERTED_TO_POLICY'] as any },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (existingActiveRenewalQuote) {
        return {
          success: true,
          idempotent: true,
          renewalTaskId: taskId,
          quotation: existingActiveRenewalQuote,
        };
      }
    }

    const existingQuote = task.policy.quotation;
    const insurerName =
      task.policy.insurerNameSnapshot ||
      existingQuote?.insurerName ||
      (task.policy.insurerDetail?.submissionPayload as any)?.insurerName ||
      task.policy.activeTpInsurer ||
      null;

    if (!insurerName) {
      throw new BadRequestException(
        'Insurer name is missing on the expiring policy. Cannot generate a renewal quote without an authoritative insurer.',
      );
    }

    const expiry = new Date();
    expiry.setDate(expiry.getDate() + 30);

    const policyType = normalizeMotorPolicyType(
      task.policy.policyType || existingQuote?.policyType,
    );
    const hasOd =
      policyType === 'STANDALONE_OD' || policyType === 'PACKAGE_COMPREHENSIVE';
    const hasTp =
      policyType === 'THIRD_PARTY_ONLY' || policyType === 'PACKAGE_COMPREHENSIVE';

    const vehicleMeta = (task.policy.motorMetadata as Record<string, any>) || {};
    const quoteMeta = (existingQuote?.motorMetadata as Record<string, any>) || {};
    const quoteSnapInputs =
      ((existingQuote?.calculationSnapshot as Record<string, any>)?.inputs as Record<string, any>) || {};

    const prevSumInsured = Number(
      existingQuote?.sumInsured || vehicleMeta.idv || 0,
    );
    const prevNcb = Number(existingQuote?.ncbPercentage || 0);
    const hasClaims = hasNcbDisqualifyingClaim(task.policy.claims);

    let revisedIdv: number | undefined;
    let depreciationPercentage: number | null = 0;
    const nextNcb = !hasOd || hasClaims
      ? 0
      : this.renewalEngine.calculateNextNCBSlab(prevNcb);

    if (hasOd) {
      if (!Number.isFinite(prevSumInsured) || prevSumInsured <= 0) {
        throw new BadRequestException(
          'A verified expiring IDV / sum insured is required to create a renewal quotation. Premium amounts cannot be used as an IDV substitute.',
        );
      }
      const registrationDate = task.policy.vehicle?.dateOfRegistration
        ? new Date(task.policy.vehicle.dateOfRegistration)
        : null;
      const manufactureYear = task.policy.vehicle?.manufactureYearMonth
        ? Number(task.policy.vehicle.manufactureYearMonth.split('/')[1] || task.policy.vehicle.manufactureYearMonth)
        : Number(vehicleMeta.manufacturingYear || vehicleMeta.registrationYear || NaN);
      const regYear = registrationDate && Number.isFinite(registrationDate.getTime())
        ? registrationDate.getFullYear()
        : manufactureYear;
      if (!Number.isFinite(regYear) || regYear < 1900 || regYear > new Date().getFullYear()) {
        throw new BadRequestException('A valid vehicle registration/manufacture year is required for renewal IDV depreciation.');
      }
      const vehicleAgeYears = Math.max(1, new Date().getFullYear() - regYear);

      try {
        const depCalc = this.renewalEngine.calculateRevisedIdv(prevSumInsured, vehicleAgeYears);
        revisedIdv = depCalc.revisedIdv;
        depreciationPercentage = depCalc.depreciationPercentage;
      } catch {
        // R-35 FIX: Require an explicitly agreed IDV for vehicles older than 5 years (no silent 10% fallback).
        const agreedIdv = Number(body?.agreedIdv);
        if (!Number.isFinite(agreedIdv) || agreedIdv <= 0) {
          throw new BadRequestException({
            code: 'REQUIRES_MUTUALLY_AGREED_IDV',
            message:
              'Vehicle is older than five years; statutory depreciation cannot determine the renewal IDV automatically. Supply an explicit positive agreedIdv.',
            vehicleAgeYears,
            expiringIdv: prevSumInsured,
          });
        }
        revisedIdv = Math.round(agreedIdv);
        depreciationPercentage = null;
      }
    }

    const vehicleCat = (task.policy.vehicleCategory as any) ||
      task.policy.vehicle?.category ||
      existingQuote?.vehicleCategory ||
      vehicleMeta.vehicleCategory ||
      'PRIVATE_CAR';

    const categoryData =
      (task.policy.vehicle?.categorySpecificData as Record<string, any>) || {};
    const engineCc = Number(
      categoryData.engineCapacityCcOrKw ??
        categoryData.engineCc ??
        vehicleMeta.vehicleDetails?.engineCc ??
        quoteMeta.vehicleDetails?.engineCc ??
        quoteSnapInputs.engineCc,
    );
    const seatingCapacity = Number(
      categoryData.seatingCapacity ??
        vehicleMeta.vehicleDetails?.seatingCapacity ??
        quoteMeta.vehicleDetails?.seatingCapacity ??
        quoteSnapInputs.seatingCapacity,
    );
    const gvwKg = Number(
      categoryData.grossVehicleWeightKg ??
        categoryData.gvwKg ??
        vehicleMeta.vehicleDetails?.gvwKg ??
        quoteMeta.vehicleDetails?.gvwKg ??
        quoteSnapInputs.gvwKg,
    );

    const calcInput: any = {
      vehicleCategory: vehicleCat,
      vehicleStatus: 'EXISTING',
      policyType,
      odTenureYears: hasOd ? 1 : undefined,
      tpTenureYears: hasTp ? 1 : undefined,
      idv: hasOd ? revisedIdv : undefined,
      ncbPercent: nextNcb,
      claimInExpiringPolicy: hasClaims,
      engineCc: Number.isFinite(engineCc) && engineCc > 0 ? engineCc : undefined,
      seatingCapacity: Number.isFinite(seatingCapacity) && seatingCapacity > 0 ? seatingCapacity : undefined,
      gvwKg: Number.isFinite(gvwKg) && gvwKg > 0 ? gvwKg : undefined,
      paCover: quoteSnapInputs.paCover,
      paidDriverLiability: quoteSnapInputs.paidDriverLiability,
      previousPolicyExpiryDate: task.policy.expiryDate?.toISOString?.() || undefined,
      ...(policyType === 'STANDALONE_OD'
        ? {
            activeTpInsurer: task.policy.activeTpInsurer || quoteSnapInputs.activeTpInsurer,
            activeTpPolicyNumber: task.policy.activeTpPolicyNumber || quoteSnapInputs.activeTpPolicyNumber,
            activeTpStartDate:
              task.policy.tpStartDate?.toISOString?.() || quoteSnapInputs.activeTpStartDate,
            activeTpExpiryDate:
              task.policy.activeTpExpiryDate?.toISOString?.() ||
              task.policy.tpExpiryDate?.toISOString?.() ||
              quoteSnapInputs.activeTpExpiryDate,
            activeTpVerificationMethod: quoteSnapInputs.activeTpVerificationMethod,
            activeTpVerificationStatus: quoteSnapInputs.activeTpVerificationStatus,
            activeTpVerifiedByUserConfirmed: quoteSnapInputs.activeTpVerifiedByUserConfirmed,
          }
        : {}),
    };

    // R-04 FIX: MotorCalculationService is the SOLE authoritative rating engine.
    // Never silently catch rating/tariff/SAOD errors and fall back to a divergent formula.
    const motorCalc = await this.motorCalculationService.calculate(calcInput);
    const revisedBase = motorCalc.outputs.basePremium;
    const gstAmount = motorCalc.outputs.totalGst;
    const totalPremium = motorCalc.outputs.totalPremium;

    const insurerId =
      (task.policy.insurerDetail?.submissionPayload as any)?.insurerId ||
      existingQuote?.insurerId ||
      null;

    // R-14 & R-15 FIX: Atomic transaction with conditional task claim + renewalOfPolicyId lineage.
    const executeAtomicCreate = async (tx: any) => {
      // Concurrency guard: atomically transition PENDING/IN_PROGRESS -> QUOTED before inserting quote
      if (typeof tx.renewalTask?.updateMany === 'function') {
        const claim = await tx.renewalTask.updateMany({
          where: {
            id: taskId,
            status: { in: ['PENDING', 'IN_PROGRESS'] },
          },
          data: { status: 'QUOTED' },
        });
        if (claim.count === 0) {
          const concurrentQuote =
            typeof tx.quotation?.findFirst === 'function'
              ? await tx.quotation.findFirst({
                  where: {
                    companyId: task.policy.companyId,
                    renewalOfPolicyId: task.policy.id,
                    deletedAt: null,
                    status: { in: ['DRAFT', 'SENT', 'ACCEPTED', 'CONVERTED_TO_POLICY'] },
                  },
                  orderBy: { createdAt: 'desc' },
                })
              : null;
          if (concurrentQuote) {
            return { idempotent: true, quotation: concurrentQuote };
          }
          throw new ConflictException(
            `Renewal task ${taskId} cannot be quoted in its current state or is being processed concurrently.`,
          );
        }
      }

      const quotationCode = await this.numberingEngine.generateNext(
        'QUOTATION',
        tx,
      );

      const createdQuote = await tx.quotation.create({
        data: {
          title: `Renewal Quote - ${task.policy.actualPolicyNumber || task.policy.policyNumber}`,
          quotationCode,
          status: 'DRAFT',
          companyId: task.policy.companyId,
          contactId: task.policy.contactId,
          accountId: task.policy.accountId,
          vehicleId: task.policy.vehicleId || existingQuote?.vehicleId || null,
          vehicleCategory: vehicleCat as any,
          policyType,
          registrationNumber:
            task.policy.vehicle?.registrationNumber ||
            existingQuote?.registrationNumber ||
            vehicleMeta.registrationNumber ||
            null,
          policyTenure: motorCalc.inputs.tpTenure,
          leadId: existingQuote?.leadId || null,
          renewalOfPolicyId: task.policy.id,
          agentId: user.agentId || task.agentId || null,
          createdById: user.id,
          insurerId,
          insurerName,
          productType: 'MOTOR',
          sumInsured: hasOd ? (revisedIdv ?? 0) : 0,
          basePremium: revisedBase,
          gstAmount,
          totalPremium,
          ncbPercentage: motorCalc.inputs.effectiveNcb,
          calculationSnapshot: {
            ...motorCalc,
            depreciationApplied:
              hasOd && depreciationPercentage !== null
                ? `${depreciationPercentage}%`
                : null,
            idvBasis:
              hasOd && depreciationPercentage === null
                ? 'MUTUALLY_AGREED_IDV'
                : hasOd
                  ? 'IRDAI_GR8_STATUTORY'
                  : 'NOT_APPLICABLE',
            calculatedAt: new Date().toISOString(),
          } as any,
          calculationVersion: motorCalc.calculationVersion,
          expiryDate: expiry,
        },
      });

      if (typeof tx.renewalTask?.updateMany !== 'function') {
        await tx.renewalTask.update({
          where: { id: taskId },
          data: { status: 'QUOTED' },
        });
      }

      return { idempotent: false, quotation: createdQuote };
    };

    const txResult =
      typeof this.prisma.$transaction === 'function'
        ? await this.prisma.$transaction((tx: any) => executeAtomicCreate(tx))
        : await executeAtomicCreate(this.prisma);

    return {
      success: true,
      idempotent: txResult.idempotent,
      renewalTaskId: taskId,
      quotation: txResult.quotation,
    };
  }

  @Post('tasks/:id/complete')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Transition renewal task to COMPLETED only after verified renewal policy issuance & payment' })
  async completeTask(
    @Param('id') taskId: string,
    @CurrentUser() user: RequestUser,
  ) {
    const effectiveCompanyId = user?.companyId || (user as any)?.organizationId;
    const scopedFilter = this.scopeResolver.resolveScopeFilter(
      user as any,
      'RENEWAL_TASK',
    );
    const task = await this.prisma.renewalTask.findFirst({
      where: {
        AND: [
          { id: taskId },
          ...(effectiveCompanyId ? [{ policy: { companyId: effectiveCompanyId } }] : []),
          ...(scopedFilter && Object.keys(scopedFilter).length > 0 ? [scopedFilter] : []),
        ],
      },
      include: {
        policy: {
          include: {
            renewedPolicies: {
              where: { deletedAt: null },
              include: {
                payments: true,
                quotation: { include: { motorPaymentRecord: true } },
              },
            },
            renewals: {
              orderBy: { renewalNumber: 'desc' },
              take: 1,
            },
          },
        },
      },
    });
    if (!task) {
      throw new NotFoundException(
        `Renewal task with ID ${taskId} not found or access denied`,
      );
    }

    // R-17 FIX: A renewal task cannot be marked COMPLETED without a verified renewal transaction
    const issuedSuccessor = (task.policy?.renewedPolicies || []).find(
      (p: any) =>
        ['ISSUED', 'ACTIVE', 'PENDING_RENEWAL'].includes(String(p.status)) &&
        (p.paymentStatus === 'SUCCESS' ||
          (Array.isArray(p.payments) && p.payments.length > 0) ||
          p.quotation?.motorPaymentRecord?.status === 'PAID'),
    );
    const hasPolicyRenewalRecord =
      Array.isArray(task.policy?.renewals) && task.policy.renewals.length > 0;

    if (!issuedSuccessor && !hasPolicyRenewalRecord) {
      throw new BadRequestException(
        'Cannot complete renewal task without an issued renewal policy referencing this policy and verified payment. Use /lost if the policy was not renewed.',
      );
    }

    if (typeof this.prisma.renewalTask.updateMany === 'function') {
      await this.prisma.renewalTask.updateMany({
        where: { policyId: task.policyId, status: { not: 'COMPLETED' } },
        data: { status: 'COMPLETED' },
      });
    }
    const updated = await this.prisma.renewalTask.update({
      where: { id: taskId },
      data: { status: 'COMPLETED' },
    });
    return {
      success: true,
      task: updated,
      renewalPolicyId: issuedSuccessor?.id || null,
    };
  }

  @Post('tasks/:id/lost')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Transition renewal task to LOST/CANCELLED using canonical persisted loss workflow' })
  async markTaskLost(
    @Param('id') taskId: string,
    @Body() dto: MarkTaskLostDto,
    @CurrentUser() user: RequestUser,
  ) {
    // R-18 FIX: Delegate to single canonical RenewalEngineService.markRenewalLost()
    return this.renewalEngine.markRenewalLost(taskId, dto, user);
  }
}
