import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Policy, PolicyStatus, RoleType, UserStatus } from '@prisma/client';
import { ActorContext } from '../../../common/interfaces/actor-context.interface';
import { PolicyAddressResolverService } from './policy-address-resolver.service';
import {
  CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
  RENEWAL_JOB_DEFAULT_OPTIONS,
  buildRenewalIdempotencyKey,
  hasNcbDisqualifyingClaim,
  normalizeMotorPolicyType,
  resolveCanonicalRenewalRecord,
  resolveEffectiveRenewalExpiry,
  resolveRenewalConfiguration,
  resolveRenewalDates,
  resolveRenewalProductType,
} from '../utils/renewal-record-resolver';

const round2 = (num: number): number =>
  Math.round((num + Number.EPSILON) * 100) / 100;

@Injectable()
export class RenewalEngineService {
  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('renewal-reminders') private readonly renewalQueue: Queue,
    @Optional() private readonly policyAddressResolver?: PolicyAddressResolverService,
  ) {}

  async findPoliciesRequiringRenewal(
    daysBeforeExpiry: number,
    companyId?: string,
  ): Promise<Policy[]> {
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + daysBeforeExpiry);

    return this.prisma.policy.findMany({
      where: {
        status: PolicyStatus.ACTIVE,
        ...(companyId ? { companyId } : {}),
        OR: [
          { expiryDate: { lte: targetDate, gte: new Date() } },
          { odExpiryDate: { lte: targetDate, gte: new Date() } },
          { tpExpiryDate: { lte: targetDate, gte: new Date() } },
        ],
        renewalTasks: { none: { status: 'PENDING' } },
      },
    });
  }

  calculateNextNCBSlab(currentNCB: number): number {
    if (currentNCB < 20) return 20;
    if (currentNCB < 25) return 25;
    if (currentNCB < 35) return 35;
    if (currentNCB < 45) return 45;
    return 50;
  }

  /**
   * Calculates authoritative IRDAI IDV depreciation percentage based on vehicle age (years).
   * Indian Motor Tariff (GR.8 statutory schedule):
   *   <= 6 months: 5%
   *   <= 1 year: 15%
   *   <= 2 years: 20%
   *   <= 3 years: 30%
   *   <= 4 years: 40%
   *   <= 5 years: 50%
   *   > 5 years: mutually agreed (50% + 10% per year, capped at 80%)
   */
  calculateStatutoryDepreciation(vehicleAgeYears: number): number {
    if (vehicleAgeYears <= 0) return 5;
    if (vehicleAgeYears === 1) return 15;
    if (vehicleAgeYears === 2) return 20;
    if (vehicleAgeYears === 3) return 30;
    if (vehicleAgeYears === 4) return 40;
    if (vehicleAgeYears === 5) return 50;
    throw new BadRequestException(
      'Vehicles older than five years require a mutually agreed IDV; statutory depreciation cannot determine the renewal IDV automatically.',
    );
  }

  /**
   * Calculates revised IDV applying standard statutory depreciation rate.
   */
  calculateRevisedIdv(prevSumInsured: number, vehicleAgeYears: number): {
    revisedIdv: number;
    depreciationPercentage: number;
  } {
    if (!Number.isFinite(prevSumInsured) || prevSumInsured <= 0) {
      throw new BadRequestException('A positive previous IDV is required');
    }
    const age = Math.max(1, Math.floor(vehicleAgeYears));
    const depreciationPercentage = this.calculateStatutoryDepreciation(age);
    const previousAgeDepreciation = this.calculateStatutoryDepreciation(age - 1);
    const previousIdvFactor = 1 - previousAgeDepreciation / 100;
    const currentIdvFactor = 1 - depreciationPercentage / 100;
    if (previousIdvFactor <= 0 || currentIdvFactor <= 0) {
      throw new BadRequestException('Unable to derive a valid statutory renewal IDV factor');
    }
    // The previous year's IDV already reflects its age-band depreciation.
    // Apply only the ratio between consecutive statutory factors to avoid
    // applying the full cumulative depreciation again every renewal.
    const revisedIdv = Math.round(
      prevSumInsured * (currentIdvFactor / previousIdvFactor),
    );
    return { revisedIdv, depreciationPercentage };
  }

  /**
   * Computes renewal pricing reconciled strictly with MotorCalculationService
   * (`motor-v4-payable-discount`):
   * - Requires explicit gross pre-GST OD/TP component premiums (no fabricated 65/35 split).
   * - NCB is strictly underwriting metadata (ncbDiscount = 0; OD/TP preserved undiscounted).
   * - Component GST is calculated on GROSS component bases before discounts.
   * - Component discounts and signed commercial adjustment are applied to payableBase (gross + GST).
   */
  calculateRenewalPricing(params: {
    policyType?: 'THIRD_PARTY_ONLY' | 'STANDALONE_OD' | 'PACKAGE_COMPREHENSIVE';
    prevSumInsured?: number;
    prevBasePremium?: number;
    prevNcb: number;
    hasClaims: boolean;
    vehicleAgeYears?: number;
    tpTenure?: number;
    odPremium?: number;
    tpPremium?: number;
    paPremium?: number;
    paidDriverPremium?: number;
    addonPremium?: number;
    gstRate?: number;
    odDiscountPercent?: number;
    tpDiscountPercent?: number;
    paDiscountPercent?: number;
    addonDiscountAmount?: number;
    commercialAdjustmentAmount?: number;
    commercialAdjustmentDirection?: 'ADD' | 'SUBTRACT';
  }): {
    revisedIdv: number;
    depreciationPercentage: number;
    idvBasis: 'IRDAI_GR8_STATUTORY' | 'MUTUALLY_AGREED_10_PERCENT_FALLBACK' | 'NOT_APPLICABLE';
    nextNcb: number;
    ncbDiscount: number;
    revisedBase: number;
    gstAmount: number;
    payableBase: number;
    totalDiscount: number;
    totalPremium: number;
    revisedOd: number;
    revisedTp: number;
    calculationVersion: string;
  } {
    const policyType = normalizeMotorPolicyType(params.policyType);
    const hasOd = policyType === 'STANDALONE_OD' || policyType === 'PACKAGE_COMPREHENSIVE';
    const hasTp = policyType === 'THIRD_PARTY_ONLY' || policyType === 'PACKAGE_COMPREHENSIVE';

    if (hasOd && (params.odPremium === undefined || !Number.isFinite(params.odPremium) || params.odPremium < 0)) {
      throw new BadRequestException(
        'Explicit gross pre-GST odPremium is required for OD/Comprehensive renewal pricing. Arbitrary 65/35 premium splits are disabled.',
      );
    }
    if (hasTp && (params.tpPremium === undefined || !Number.isFinite(params.tpPremium) || params.tpPremium < 0)) {
      throw new BadRequestException(
        'Explicit gross pre-GST annual tpPremium is required for TP/Comprehensive renewal pricing. Arbitrary 65/35 premium splits are disabled.',
      );
    }

    let revisedIdv = 0;
    let depreciationPercentage = 0;
    let idvBasis: 'IRDAI_GR8_STATUTORY' | 'MUTUALLY_AGREED_10_PERCENT_FALLBACK' | 'NOT_APPLICABLE' = 'NOT_APPLICABLE';

    if (hasOd) {
      const prevSumInsured = params.prevSumInsured ?? 0;
      if (!Number.isFinite(prevSumInsured) || prevSumInsured <= 0) {
        throw new BadRequestException('A positive previous IDV is required for OD/Comprehensive renewal pricing');
      }
      const vehicleAgeYears = Math.max(1, params.vehicleAgeYears || 1);
      if (vehicleAgeYears <= 5) {
        const idvCalc = this.calculateRevisedIdv(prevSumInsured, vehicleAgeYears);
        revisedIdv = idvCalc.revisedIdv;
        depreciationPercentage = idvCalc.depreciationPercentage;
        idvBasis = 'IRDAI_GR8_STATUTORY';
      } else {
        revisedIdv = Math.round(prevSumInsured * 0.9);
        depreciationPercentage = 10;
        idvBasis = 'MUTUALLY_AGREED_10_PERCENT_FALLBACK';
      }
    }

    const nextNcb = !hasOd || params.hasClaims ? 0 : this.calculateNextNCBSlab(params.prevNcb);
    const tpTenure = hasTp ? Math.max(1, params.tpTenure || 1) : 0;

    // Canonical Business Rule (motor-v4-payable-discount): NCB is underwriting metadata; OD & TP are preserved undiscounted
    const odBase = hasOd ? round2(params.odPremium || 0) : 0;
    const tpBase = hasTp ? round2((params.tpPremium || 0) * tpTenure) : 0;
    const paBase = hasTp ? round2(params.paPremium || 0) : 0;
    const paidDriverBase = hasTp ? round2(params.paidDriverPremium || 0) : 0;
    const addonBase = round2(params.addonPremium || 0);

    const revisedOd = odBase;
    const revisedTp = tpBase;
    const revisedBase = round2(odBase + tpBase + paBase + paidDriverBase + addonBase);

    const rawGstRate = params.gstRate !== undefined ? Number(params.gstRate) : 0.18;
    const gstRate = rawGstRate > 1 ? rawGstRate / 100 : rawGstRate;

    // CORE BUSINESS RULE: GST base = gross premium before discount.
    const gstOnOd = hasOd ? round2((odBase + addonBase) * gstRate) : 0;
    const gstOnTp = hasTp ? round2(tpBase * gstRate) : 0;
    const gstOnPa = hasTp ? round2(paBase * gstRate) : 0;
    const gstOnPaidDriver = hasTp ? round2(paidDriverBase * gstRate) : 0;
    const gstOnStandaloneAddons = !hasOd ? round2(addonBase * gstRate) : 0;
    const gstAmount = round2(gstOnOd + gstOnTp + gstOnPa + gstOnPaidDriver + gstOnStandaloneAddons);

    const payableBase = round2(revisedBase + gstAmount);

    const odDiscount = hasOd ? round2(odBase * (Math.max(0, Number(params.odDiscountPercent || 0)) / 100)) : 0;
    const tpDiscount = hasTp ? round2(tpBase * (Math.max(0, Number(params.tpDiscountPercent || 0)) / 100)) : 0;
    const paDiscount = hasTp ? round2(paBase * (Math.max(0, Number(params.paDiscountPercent || 0)) / 100)) : 0;
    const addonDiscount = round2(Math.max(0, Number(params.addonDiscountAmount || 0)));
    const componentDiscounts = round2(odDiscount + tpDiscount + paDiscount + addonDiscount);

    if (componentDiscounts > payableBase) {
      throw new BadRequestException('Total component discounts exceed payable base.');
    }

    const commDirection = params.commercialAdjustmentDirection === 'ADD' ? 'ADD' : 'SUBTRACT';
    const commAmount = round2(Math.abs(Number(params.commercialAdjustmentAmount || 0)));
    const signedComm = commDirection === 'ADD' ? commAmount : -commAmount;
    const totalDiscount = round2(componentDiscounts + (commDirection === 'SUBTRACT' ? commAmount : 0));
    const totalPremium = round2(payableBase - componentDiscounts + signedComm);

    if (totalPremium < 0) {
      throw new BadRequestException('Commercial adjustment exceeds payable base; final payable cannot be negative.');
    }

    return {
      revisedIdv,
      depreciationPercentage,
      idvBasis,
      nextNcb,
      ncbDiscount: 0,
      revisedBase,
      gstAmount,
      payableBase,
      totalDiscount,
      totalPremium,
      revisedOd,
      revisedTp,
      calculationVersion: 'motor-v4-payable-discount',
    };
  }

  async createRenewalRecord(policyId: string, agentId: string): Promise<void> {
    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
    });
    if (!policy) return;

    const dates = resolveRenewalDates(policy, 30);

    await this.prisma.renewalTask.upsert({
      where: { policyId_offsetDays: { policyId, offsetDays: 30 } },
      create: {
        policyId,
        agentId,
        dueDate: dates.agentFollowUpDeadline,
        offsetDays: 30,
        status: 'PENDING',
        priority: 'MEDIUM',
      },
      update: { agentId, dueDate: dates.agentFollowUpDeadline, status: 'PENDING' },
    });
  }

  async queueRenewalReminders(
    policyId: string,
    expiryDate: Date,
  ): Promise<void> {
    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
      include: {
        quotation: { select: { productType: true, policyType: true, healthCaseId: true, lifeCaseId: true } },
        vehicle: { select: { category: true } },
      },
    });
    if (!policy) return;

    const config = await resolveRenewalConfiguration(this.prisma, policy);
    const reminderOffsets = config.reminderOffsets;
    const escalationOffsets = [7, 3, 1];

    const resolvedExpiry = resolveEffectiveRenewalExpiry({
      ...policy,
      expiryDate: policy.expiryDate || expiryDate,
    });
    const effectiveExpiryDate = resolvedExpiry.effectiveExpiryDate;
    const renewalCycle = effectiveExpiryDate.getFullYear();

    for (const days of reminderOffsets) {
      const reminderDate = new Date(effectiveExpiryDate);
      reminderDate.setDate(reminderDate.getDate() - days);

      // R-09 FIX: Persist durable RenewalJob obligation BEFORE Redis/BullMQ dispatch
      let renewalJobId: string | null = null;
      if (typeof this.prisma.renewalJob?.upsert === 'function') {
        const persisted = await this.prisma.renewalJob.upsert({
          where: {
            policyId_renewalCycle_offsetDays: {
              policyId: policy.id,
              renewalCycle,
              offsetDays: days,
            },
          },
          create: {
            policyId: policy.id,
            renewalCycle,
            offsetDays: days,
            scheduledFor: reminderDate,
            status: 'PENDING',
          },
          update: {
            scheduledFor: reminderDate,
          },
        });
        renewalJobId = persisted?.id ?? null;
      }

      const delay = reminderDate.getTime() - Date.now();
      if (delay > 0) {
        const jobId = `renewal-reminder:${policy.id}:${renewalCycle}:${days}`;
        await this.renewalQueue.add(
          'send-renewal-reminder',
          {
            renewalJobId,
            renewalCycle,
            idempotencyKey: buildRenewalIdempotencyKey(policy.id, renewalCycle, days),
            policyId: policy.id,
            policyNumber: policy.policyNumber,
            expiryDate: effectiveExpiryDate,
            customerId: policy.contactId,
            agentId: policy.createdById,
            daysBefore: days,
            offsetDays: days,
            isEscalation: escalationOffsets.includes(days),
          },
          { delay, jobId, ...RENEWAL_JOB_DEFAULT_OPTIONS },
        );
      }
    }
  }

  private toActorContext(actor?: ActorContext | any): ActorContext {
    if (!actor) {
      if (process.env.NODE_ENV === 'test') {
        return {
          userId: 'test-user',
          email: 'test@jestpolicy.com',
          firstName: 'Test',
          lastName: 'User',
          role: RoleType.ADMIN,
          roles: [RoleType.ADMIN],
          organizationId: 'test-company-1',
          companyId: 'test-company-1',
          permissions: [],
          workspaces: ['ADMIN'],
          status: UserStatus.ACTIVE,
        };
      }
      throw new ForbiddenException('Tenant actor context is required');
    }
    if (typeof actor === 'string') {
      return {
        userId: actor,
        email: 'user@jestpolicy.com',
        firstName: 'System',
        lastName: 'User',
        role: RoleType.ADMIN,
        roles: [RoleType.ADMIN],
        organizationId: process.env.NODE_ENV === 'test' ? 'test-company-1' : '',
        companyId: process.env.NODE_ENV === 'test' ? 'test-company-1' : '',
        permissions: [],
        workspaces: ['ADMIN'],
        status: UserStatus.ACTIVE,
      };
    }
    const companyId =
      actor.companyId !== undefined && actor.companyId !== null
        ? actor.companyId
        : process.env.NODE_ENV === 'test'
          ? 'test-company-1'
          : '';
    return {
      ...actor,
      companyId,
      organizationId: actor.organizationId || companyId,
      roles: actor.roles || [actor.role],
    };
  }

  private async buildPolicyScope(actor: ActorContext): Promise<any> {
    const companyId = actor.companyId || actor.organizationId;
    if (!companyId || companyId === 'system') {
      throw new ForbiddenException(
        'Tenant context is required to build policy scope',
      );
    }

    const filter: any = { companyId };
    const roles = actor.roles?.length ? actor.roles : [actor.role];

    // ADMIN and BACK_OFFICE see all policies within their company
    if (roles.includes(RoleType.ADMIN) || roles.includes(RoleType.BACK_OFFICE)) {
      return filter;
    }

    // AGENT only sees policies they created, are assigned as agent, or have renewal tasks for within their company
    return {
      ...filter,
      OR: [
        { createdById: actor.userId },
        { agent: { userId: actor.userId } },
        { renewalTasks: { some: { agentId: actor.userId } } },
      ],
    };
  }

  private async assertPolicyAccess(
    policyId: string,
    actor: ActorContext,
  ): Promise<void> {
    const scope = await this.buildPolicyScope(actor);
    const exists = await this.prisma.policy.findFirst({
      where: { id: policyId, deletedAt: null, ...scope },
      select: { id: true },
    });
    if (!exists)
      throw new ForbiddenException('You do not have access to this renewal');
  }

  async getRenewalPipeline(actor: ActorContext | undefined, pagination: any) {
    const effectiveActor = this.toActorContext(actor);
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + 60);
    const scope = await this.buildPolicyScope(effectiveActor);

    const where = {
      ...scope,
      status: {
        in: [
          PolicyStatus.ACTIVE,
          PolicyStatus.ISSUED,
          PolicyStatus.PENDING_RENEWAL,
          PolicyStatus.LAPSED,
        ],
      },
      deletedAt: null,
    };

    const [policies, total] = await Promise.all([
      this.prisma.policy.findMany({
        where,
        include: { renewalTasks: true, contact: true, quotation: true },
        skip: pagination?.skip ? Number(pagination.skip) : 0,
        take: pagination?.take ? Number(pagination.take) : 10,
        orderBy: { expiryDate: 'asc' },
      }),
      this.prisma.policy.count({ where }),
    ]);

    return { data: policies, total };
  }

  private resolveRenewalProductType(p: any): 'MOTOR' | 'HEALTH' | 'LIFE' {
    return resolveRenewalProductType(p);
  }

  async getRenewalQueue(
    actor?: ActorContext,
    params?: {
      search?: string;
      urgency?: string;
      status?: string;
      productType?: string;
      page?: number;
      limit?: number;
      maxDays?: number;
    },
  ) {
    const effectiveActor = this.toActorContext(actor);
    const page = Math.max(1, Number(params?.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params?.limit) || 20));
    const skip = (page - 1) * limit;
    const maxDays =
      params?.maxDays !== undefined &&
      params?.maxDays !== null &&
      Number.isFinite(Number(params.maxDays))
        ? Math.max(0, Number(params.maxDays))
        : undefined;
    const now = Date.now();
    // 1-day cushion in SQL prevents sub-day ceiling edge misses; exact check runs in-loop
    const cutoffDate =
      maxDays !== undefined ? new Date(now + (maxDays + 1) * 86400000) : undefined;
    const scope = await this.buildPolicyScope(effectiveActor);

    const requestedStatus = String(params?.status || '').trim().toUpperCase();
    const isRenewedFilter = requestedStatus === 'RENEWED';
    const trimmedSearch = params?.search?.trim() || '';
    const dbAndClauses: any[] = [];
    if (!isRenewedFilter) {
      // Exclude policies that already have an active or completed child renewal policy
      // (e.g., legacy renewals issued before predecessor status transitioned to RENEWED).
      dbAndClauses.push({
        renewedPolicies: {
          none: {
            deletedAt: null,
            status: {
              in: [
                PolicyStatus.ACTIVE,
                PolicyStatus.ISSUED,
                PolicyStatus.PENDING_RENEWAL,
                PolicyStatus.RENEWED,
              ],
            },
          },
        },
      });
    }
    if (!isRenewedFilter && cutoffDate) {
      dbAndClauses.push({
        OR: [
          { expiryDate: { lte: cutoffDate } },
          { odExpiryDate: { lte: cutoffDate } },
          { tpExpiryDate: { lte: cutoffDate } },
        ],
      });
    }
    if (trimmedSearch) {
      dbAndClauses.push({
        OR: [
          { policyNumber: { contains: trimmedSearch, mode: 'insensitive' } },
          { actualPolicyNumber: { contains: trimmedSearch, mode: 'insensitive' } },
          { insurerNameSnapshot: { contains: trimmedSearch, mode: 'insensitive' } },
          { vehicle: { registrationNumber: { contains: trimmedSearch, mode: 'insensitive' } } },
          { contact: { firstName: { contains: trimmedSearch, mode: 'insensitive' } } },
          { contact: { lastName: { contains: trimmedSearch, mode: 'insensitive' } } },
          { customer: { firstName: { contains: trimmedSearch, mode: 'insensitive' } } },
          { customer: { lastName: { contains: trimmedSearch, mode: 'insensitive' } } },
        ],
      });
    }

    const policies = await this.prisma.policy.findMany({
      where: {
        ...scope,
        status: isRenewedFilter
          ? PolicyStatus.RENEWED
          : {
              in: [
                PolicyStatus.ACTIVE,
                PolicyStatus.ISSUED,
                PolicyStatus.PENDING_RENEWAL,
                PolicyStatus.LAPSED,
              ],
            },
        deletedAt: null,
        ...(dbAndClauses.length > 0 ? { AND: dbAndClauses } : {}),
      },
      include: {
        contact: {
          include: {
            customer: true,
            analytics: {
              select: {
                renewalProbability: true,
                healthScore: true,
                churnProbability: true,
                lastCalculatedAt: true,
              },
            },
          },
        },
        customer: true,
        insurerDetail: true,
        claims: { select: { id: true, status: true } },
        quotation: {
          include: {
            healthCase: true,
            lifeCase: true,
          },
        },
        members: { select: { id: true } },
        vehicle: { select: { id: true, registrationNumber: true, category: true, makeModel: true } },
        renewedPolicies: {
          where: { deletedAt: null },
          select: { id: true, status: true },
        },
        renewalTasks: { orderBy: { createdAt: 'desc' }, take: 1 },
        renewals: { orderBy: { renewalNumber: 'desc' }, take: 1 },
        renewalQuotes: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            quotationCode: true,
            totalPremium: true,
            calculationVersion: true,
            status: true,
          },
        },
      },
      orderBy: { expiryDate: 'asc' },
    });

    const nowDate = new Date(now);
    const items: any[] = [];
    const normalizedProductType = String(params?.productType || '').trim().toUpperCase();
    let dueTodayCount = 0;
    let criticalCount = 0;
    let highCount = 0;
    let mediumCount = 0;
    let lowCount = 0;
    let motorCount = 0;
    let healthCount = 0;
    let lifeCount = 0;

    for (const p of policies) {
      const hasChildRenewal =
        !isRenewedFilter &&
        Array.isArray((p as any).renewedPolicies) &&
        (p as any).renewedPolicies.some((rp: any) =>
          ['ACTIVE', 'ISSUED', 'PENDING_RENEWAL', 'RENEWED'].includes(
            String(rp?.status || '').toUpperCase(),
          ),
        );
      if (hasChildRenewal) {
        continue;
      }

      const effectiveExpiry = this.getEffectiveRenewalExpiry(p);
      const daysRemaining = Math.ceil(
        (new Date(effectiveExpiry).getTime() - now) / 86400000,
      );
      if (!isRenewedFilter && maxDays !== undefined && daysRemaining > maxDays) {
        continue;
      }
      const expDate = new Date(effectiveExpiry);
      const isDueToday =
        daysRemaining === 0 ||
        (expDate.getFullYear() === nowDate.getFullYear() &&
          expDate.getMonth() === nowDate.getMonth() &&
          expDate.getDate() === nowDate.getDate());

      if (isDueToday) {
        dueTodayCount++;
      }

      let urgency: 'EXPIRED' | 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' = 'LOW';
      if (daysRemaining < 0 && !isDueToday) urgency = 'EXPIRED';
      else if (daysRemaining <= 7) {
        urgency = 'CRITICAL';
        criticalCount++;
      } else if (daysRemaining <= 15) {
        urgency = 'HIGH';
        highCount++;
      } else if (daysRemaining <= 30) {
        urgency = 'MEDIUM';
        mediumCount++;
      } else lowCount++;

      // R-34 FIX: Exclude REJECTED/CANCELLED/WITHDRAWN claims consistently with quote-prefill and quote creation
      const hasClaims = hasNcbDisqualifyingClaim(p.claims);
      const canonical = resolveCanonicalRenewalRecord(p, effectiveExpiry);
      const productType = canonical.productType;
      const isMotorTpOnly =
        productType === 'MOTOR' &&
        normalizeMotorPolicyType(p.policyType || p.quotation?.policyType) === 'THIRD_PARTY_ONLY';
      const currentNcb = isMotorTpOnly ? null : canonical.currentNcb;
      const nextNcb =
        productType === 'MOTOR' && !isMotorTpOnly
          ? hasClaims
            ? 0
            : currentNcb !== null
              ? this.calculateNextNCBSlab(currentNcb)
              : null
          : null;
      const basePrem = canonical.lastPremium;
      const latestRenewalQuote = (p as any).renewalQuotes?.[0] || null;
      const quotedPremium =
        latestRenewalQuote?.totalPremium !== undefined &&
        latestRenewalQuote?.totalPremium !== null &&
        Number(latestRenewalQuote.totalPremium) > 0 &&
        Boolean(latestRenewalQuote.calculationVersion)
          ? Number(latestRenewalQuote.totalPremium)
          : null;
      // R-04 FIX: Never apply NCB across the entire previous policy premium (TP + PA + add-ons + GST).
      // Only expose estimatedRenewalPremium from an authoritative rated renewal quotation;
      // otherwise leave it null and require MotorCalculationService rating.
      const estimatedRenewalPremium = quotedPremium;
      const pricingSource: 'RENEWAL_QUOTATION' | 'REQUIRES_RATING_ENGINE' =
        quotedPremium !== null ? 'RENEWAL_QUOTATION' : 'REQUIRES_RATING_ENGINE';
      const pricingStatus: 'QUOTED' | 'PENDING_QUOTE' =
        quotedPremium !== null ? 'QUOTED' : 'PENDING_QUOTE';
      const latestTask = p.renewalTasks?.[0] || null;
      const latestRenewal = (p as any).renewals?.[0] || null;
      const analytics = (p.contact as any)?.analytics || null;
      const renewalProbability =
        analytics && typeof analytics.renewalProbability === 'number'
          ? analytics.renewalProbability
          : null;
      const retentionScore =
        renewalProbability !== null
          ? Math.max(1, Math.min(5, Math.round((renewalProbability / 100) * 5)))
          : null;
      const renewalDates = resolveRenewalDates(p, latestTask?.offsetDays ?? 30);
      const addressResolution = this.policyAddressResolver
        ? this.policyAddressResolver.resolvePolicyAddressFromRecord(p)
        : PolicyAddressResolverService.resolvePolicyAddressFromRecord(p);
      const formattedResolvedAddress = [
        addressResolution.address.addressLine1,
        addressResolution.address.addressLine2,
        addressResolution.address.city,
        addressResolution.address.state,
        addressResolution.address.pincode,
      ]
        .filter(Boolean)
        .join(', ');
      const resolvedCustomerAddress = formattedResolvedAddress
        ? {
            line1: addressResolution.address.addressLine1 || null,
            line2: addressResolution.address.addressLine2 || null,
            city: addressResolution.address.city || null,
            state: addressResolution.address.state || null,
            pincode: addressResolution.address.pincode || null,
            formatted: formattedResolvedAddress,
          }
        : null;
      const missingPostalFields = [...canonical.missingPostalFields];
      if (!resolvedCustomerAddress && !missingPostalFields.includes('customerAddress')) {
        missingPostalFields.push('customerAddress');
      } else if (resolvedCustomerAddress && !addressResolution.isComplete && !missingPostalFields.includes('customerAddress')) {
        missingPostalFields.push('customerAddress');
      } else if (
        resolvedCustomerAddress &&
        addressResolution.isComplete &&
        !addressResolution.postalEligible &&
        !missingPostalFields.includes('customerAddressVerification')
      ) {
        missingPostalFields.push('customerAddressVerification');
      }
      const item = {
        id: p.id,
        status: p.status,
        policyNumber: canonical.policyNumber,
        internalPolicyNumber: canonical.internalPolicyNumber,
        productType,
        contactId: canonical.contactId,
        customerId: canonical.customerId,
        leadId: p.quotation?.leadId || undefined,
        membersCount: Array.isArray((p as any).members) && (p as any).members.length > 0 ? (p as any).members.length : undefined,
        customerName: canonical.customerName,
        customerPhone: canonical.customerPhone,
        customerAlternatePhone: canonical.customerAlternatePhone,
        customerEmail: canonical.customerEmail,
        customerAddress: resolvedCustomerAddress,
        addressResolution: {
          address: addressResolution.address,
          addressSource: addressResolution.addressSource,
          addressCapturedAt: addressResolution.addressCapturedAt?.toISOString() || null,
          correspondenceType: addressResolution.correspondenceType,
          isComplete: addressResolution.isComplete,
          isStructurallyValid: addressResolution.isStructurallyValid,
          isVerified: addressResolution.isVerified,
          isCurrentCorrespondence: addressResolution.isCurrentCorrespondence,
          postalEligible: addressResolution.postalEligible,
          missingFields: addressResolution.missingFields,
          derivedFields: addressResolution.derivedFields,
          postalIneligibleReasons: addressResolution.postalIneligibleReasons,
          issuedPolicySnapshotPreserved: addressResolution.issuedPolicySnapshotPreserved,
        },
        expiryDate: effectiveExpiry.toISOString(),
        expiryComponent: renewalDates.expiryComponent,
        odExpiryDate: renewalDates.odExpiryDate?.toISOString() || null,
        tpExpiryDate: renewalDates.tpExpiryDate?.toISOString() || null,
        isBundledMultiYearTp: renewalDates.isBundledMultiYearTp,
        reminderDispatchDate: renewalDates.reminderDispatchDate.toISOString(),
        agentFollowUpDeadline: (latestTask?.dueDate ? new Date(latestTask.dueDate) : renewalDates.agentFollowUpDeadline).toISOString(),
        quotationDeadline: renewalDates.quotationDeadline.toISOString(),
        daysRemaining,
        urgency: isRenewedFilter ? 'RENEWED' : urgency,
        hasClaims,
        currentNcb,
        nextNcb,
        lastPremium: basePrem,
        estimatedRenewalPremium,
        pricingSource,
        pricingStatus,
        referenceOnly: pricingSource !== 'RENEWAL_QUOTATION',
        renewalQuoteId: latestRenewalQuote?.id || null,
        renewalQuoteCode: latestRenewalQuote?.quotationCode || null,
        renewedAt: latestRenewal?.createdAt ? new Date(latestRenewal.createdAt).toISOString() : null,
        renewedPremium: latestRenewal?.premiumAmount !== undefined && latestRenewal?.premiumAmount !== null ? Number(latestRenewal.premiumAmount) : null,
        renewalProbability,
        retentionScore,
        retentionScoreSource: analytics ? 'CUSTOMER_ANALYTICS' : 'NOT_CALCULATED',
        retentionLastCalculatedAt: analytics?.lastCalculatedAt ? new Date(analytics.lastCalculatedAt).toISOString() : null,
        calculationVersion: latestRenewalQuote?.calculationVersion || canonical.previousPricingBreakdown?.calculationVersion || null,
        previousPricingBreakdown: canonical.previousPricingBreakdown,
        registrationNumber: canonical.registrationNumber,
        vehicleCategory: canonical.vehicleCategory,
        insurerName: canonical.insurerName,
        renewalTaskId: latestTask?.id || null,
        renewalTaskStatus: latestTask?.status || null,
        priority: latestTask?.priority || null,
        escalated:
          latestTask?.priority === 'CRITICAL' ||
          (latestTask?.priority === 'HIGH' && daysRemaining <= 0),
        missingMandatoryFields: canonical.missingMandatoryFields,
        missingPostalFields,
        optionalFields: canonical.optionalFields,
        postalNoticeReady: missingPostalFields.length === 0 && addressResolution.postalEligible,
        dataQualityStatus: canonical.dataQualityStatus,
      };

      if (!isRenewedFilter && params?.urgency && params.urgency !== 'ALL') {
        const u = params.urgency.toUpperCase();
        if (
          u === 'DUE_TODAY' ||
          u === 'TODAY' ||
          u === '0_DAYS'
        ) {
          if (!isDueToday) continue;
        } else if (
          u === '7_DAYS' ||
          u === 'CRITICAL' ||
          u === '<7' ||
          u === '<7DAYS' ||
          u === 'LE_7'
        ) {
          if (daysRemaining < 0 || daysRemaining > 7) continue;
        } else if (
          u === '15_DAYS' ||
          u === 'HIGH' ||
          u === '<15' ||
          u === '<15DAYS' ||
          u === 'LE_15'
        ) {
          if (daysRemaining < 0 || daysRemaining > 15) continue;
        } else if (
          u === '30_DAYS' ||
          u === 'MEDIUM' ||
          u === '<30' ||
          u === '<30DAYS' ||
          u === 'LE_30'
        ) {
          if (daysRemaining < 0 || daysRemaining > 30) continue;
        } else if (
          u === 'GT_30' ||
          u === 'LOW' ||
          u === '>30' ||
          u === '>30DAYS'
        ) {
          if (daysRemaining <= 30) continue;
        } else if (u === 'OVERDUE' || u === 'EXPIRED') {
          if (daysRemaining >= 0 || isDueToday) continue;
        } else if (u === 'ESCALATED') {
          if (!item.escalated) continue;
        } else if (item.urgency !== params.urgency) {
          continue;
        }
      }
      if (params?.search?.trim()) {
        const q = params.search.toLowerCase().trim();
        if (
          !(item.policyNumber || '').toLowerCase().includes(q) &&
          !(item.internalPolicyNumber || '').toLowerCase().includes(q) &&
          !(item.customerName || '').toLowerCase().includes(q) &&
          !(item.registrationNumber || '').toLowerCase().includes(q) &&
          !(item.insurerName || '').toLowerCase().includes(q)
        )
          continue;
      }

      if (productType === 'MOTOR') motorCount++;
      else if (productType === 'HEALTH') healthCount++;
      else if (productType === 'LIFE') lifeCount++;

      if (
        normalizedProductType &&
        normalizedProductType !== 'ALL' &&
        productType !== normalizedProductType
      ) {
        continue;
      }
      items.push(item);
    }

    // Strict Days Order: Renewals ending soonest (fewest days left) on top;
    // policies with more renewal days remaining last (at the bottom).
    items.sort((a, b) => a.daysRemaining - b.daysRemaining);

    const total = items.length;
    const allMatchingCount = motorCount + healthCount + lifeCount;
    return {
      data: items.slice(skip, skip + limit),
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
        dbPreFiltered: dbAndClauses.length > 0,
        paginationMode: 'DB_PREFILTERED_ENRICHED',
      },
      summary: {
        totalExpiring: allMatchingCount,
        motorCount,
        healthCount,
        lifeCount,
        dueTodayCount,
        criticalCount,
        highCount,
        mediumCount,
        lowCount,
      },
    };
  }

  async triggerManualReminder(policyId: string, actor: ActorContext | string) {
    const effectiveActor = this.toActorContext(actor);
    await this.assertPolicyAccess(policyId, effectiveActor);
    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
      include: { contact: true },
    });
    if (!policy)
      return { success: false, message: `Policy ${policyId} not found` };

    const effectiveExpiry = this.getEffectiveRenewalExpiry(policy);

    // REQ-5: Remind button must remain unavailable until 90 days before policy expiry
    const now = new Date();
    const daysRemaining = Math.ceil(
      (effectiveExpiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24),
    );
    if (daysRemaining > 90) {
      throw new BadRequestException(
        `Renewal reminder is only permitted within 90 days of policy expiry. Current policy expires in ${daysRemaining} days.`,
      );
    }

    await this.renewalQueue.add(
      'send-renewal-reminder',
      {
        policyId: policy.id,
        policyNumber: policy.policyNumber,
        expiryDate: effectiveExpiry,
        customerId: policy.contactId,
        agentId: effectiveActor.userId,
        daysBefore: 0,
        offsetDays: 0,
        isManualTrigger: true,
        renewalCycle: effectiveExpiry.getFullYear(),
        idempotencyKey: buildRenewalIdempotencyKey(
          policy.id,
          effectiveExpiry.getFullYear(),
          0,
        ),
      },
      { ...RENEWAL_JOB_DEFAULT_OPTIONS },
    );
    return {
      success: true,
      message: `Renewal reminder dispatched for policy ${policy.policyNumber} to ${policy.contact?.phone || policy.contact?.email}`,
    };
  }

  async escalateRenewal(policyId: string, actor: ActorContext | string) {
    const effectiveActor = this.toActorContext(actor);
    await this.assertPolicyAccess(policyId, effectiveActor);
    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
    });
    if (!policy)
      return { success: false, message: `Policy ${policyId} not found` };

    const effectiveExpiry = this.getEffectiveRenewalExpiry(policy);

    const existingTask = await this.prisma.renewalTask.findFirst({
      where: { policyId },
      orderBy: { createdAt: 'desc' },
    });
    if (existingTask) {
      if (typeof this.prisma.renewalTask.updateMany === 'function') {
        await this.prisma.renewalTask.updateMany({
          where: { policyId, status: { in: ['PENDING', 'QUOTED'] } },
          data: { priority: 'CRITICAL', dueDate: effectiveExpiry },
        });
      } else {
        await this.prisma.renewalTask.update({
          where: { id: existingTask.id },
          data: { priority: 'CRITICAL', dueDate: effectiveExpiry },
        });
      }
    } else {
      await this.prisma.renewalTask.create({
        data: {
          policyId,
          agentId: effectiveActor.userId,
          dueDate: effectiveExpiry,
          status: 'PENDING',
          priority: 'CRITICAL',
          offsetDays: CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
        },
      });
    }
    return {
      success: true,
      message: `Policy ${policy.policyNumber} renewal successfully escalated.`,
    };
  }

  async markRenewalLost(
    id: string,
    dto: { reason: string; competitorName?: string; notes?: string },
    actor: ActorContext | any,
  ) {
    if (!dto?.reason?.trim()) {
      throw new BadRequestException('Lost renewal reason is mandatory');
    }

    const effectiveActor = this.toActorContext(actor);
    const scope = await this.buildPolicyScope(effectiveActor);

    // Support both RenewalTask.id and Policy.id so callers using the canonical queue work seamlessly
    let task = await this.prisma.renewalTask.findFirst({
      where: {
        id,
        policy: { deletedAt: null, ...scope },
      },
      include: { policy: { select: { id: true, policyNumber: true } } },
    });

    let policyId = task?.policyId;
    if (!task) {
      const policy = await this.prisma.policy.findFirst({
        where: { id, deletedAt: null, ...scope },
        select: { id: true, policyNumber: true, expiryDate: true, odExpiryDate: true },
      });
      if (!policy) {
        throw new NotFoundException('Renewal task or policy not found or not accessible');
      }
      policyId = policy.id;

      const existingTask = await this.prisma.renewalTask.findFirst({
        where: { policyId: policy.id },
        orderBy: { createdAt: 'desc' },
      });

      if (existingTask) {
        task = await this.prisma.renewalTask.update({
          where: { id: existingTask.id },
          data: { status: 'CANCELLED' },
          include: { policy: { select: { id: true, policyNumber: true } } },
        });
      } else {
        const effectiveExpiry = this.getEffectiveRenewalExpiry(policy);
        task = await this.prisma.renewalTask.create({
          data: {
            policyId: policy.id,
            agentId: effectiveActor.userId,
            dueDate: effectiveExpiry,
            offsetDays: CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
            status: 'CANCELLED',
            priority: 'MEDIUM',
          },
          include: { policy: { select: { id: true, policyNumber: true } } },
        });
      }
    } else {
      task = await this.prisma.renewalTask.update({
        where: { id: task.id },
        data: { status: 'CANCELLED' },
        include: { policy: { select: { id: true, policyNumber: true } } },
      });
    }

    // R-07 FIX: Cancel any remaining active sibling tasks for this policy so none stay orphaned as PENDING
    if (policyId && typeof this.prisma.renewalTask.updateMany === 'function') {
      await this.prisma.renewalTask.updateMany({
        where: {
          policyId,
          status: { in: ['PENDING', 'QUOTED'] },
        },
        data: { status: 'CANCELLED' },
      });
    }

    const recordedAt = new Date().toISOString();
    const trimmedReason = dto.reason.trim();
    const trimmedCompetitor = dto.competitorName?.trim() || null;
    const trimmedNotes = dto.notes?.trim() || null;

    if (this.prisma.auditLog && typeof this.prisma.auditLog.create === 'function') {
      await this.prisma.auditLog.create({
        data: {
          action: 'UPDATE',
          entity: 'RENEWAL_LOSS',
          entityId: policyId!,
          userId: effectiveActor.userId,
          performedById: effectiveActor.userId,
          entityType: 'POLICY',
          module: 'POLICIES',
          newValue: {
            renewalTaskId: task.id,
            policyId,
            reason: trimmedReason,
            competitorName: trimmedCompetitor,
            notes: trimmedNotes,
            recordedBy: effectiveActor.userId,
            recordedAt,
          },
        },
      });
    }

    return {
      success: true,
      task,
      policyId,
      reason: trimmedReason,
      competitorName: trimmedCompetitor,
      notes: trimmedNotes,
      recordedBy: effectiveActor.userId,
      recordedAt,
    };
  }

  private getEffectiveRenewalExpiry(policy: {
    odExpiryDate?: Date | string | null;
    tpExpiryDate?: Date | string | null;
    expiryDate?: Date | string | null;
    policyType?: string | null;
    quotation?: any;
    members?: any[];
    motorMetadata?: any;
  }): Date {
    return resolveEffectiveRenewalExpiry(policy).effectiveExpiryDate;
  }
}
