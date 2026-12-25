import { PolicyAddressResolverService } from '../../policies/services/policy-address-resolver.service';
import { PosEligibilityService } from '../../pos-partners/services/pos-eligibility.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import {
  AuditAction,
  RoleType,
  Prisma,
  InspectionStatus,
  PolicyStatus,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { IssueMotorPolicyDto } from '../dto/issue-motor-policy.dto';
import { MotorPaymentTrackingService } from './motor-payment-tracking.service';
import { ActorContext } from '../../../common/interfaces/actor-context.interface';
import { ResourceAuthorizationService } from '../../../common/services/resource-authorization.service';
import { NumberingEngineService } from '../../administration/services/numbering-engine/numbering-engine.service';
import { MotorPolicyDateService } from './motor-policy-date.service';
import {
  CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
  resolveRenewalConfiguration,
} from '../../policies/utils/renewal-record-resolver';

@Injectable()
export class MotorPolicyIssuanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentService: MotorPaymentTrackingService,
    private readonly authzService: ResourceAuthorizationService,
    private readonly numberingEngine: NumberingEngineService,
    @Optional()
    private readonly policyDateService: MotorPolicyDateService = new MotorPolicyDateService(),
    @Optional()
    private readonly addressResolver?: PolicyAddressResolverService,
    @Optional()
    private readonly posEligibilityService?: PosEligibilityService,
  ) {}

  async issuePolicy(
    quotationId: string,
    dto: IssueMotorPolicyDto,
    actor: ActorContext,
  ) {
    // 1. Authoritative Resource Authorization Check
    this.authzService.authorize(actor, 'POLICY', 'ISSUE');

    const startDate = dto.startDate ? new Date(dto.startDate) : new Date();
    const defaultEnd = new Date(startDate);
    defaultEnd.setFullYear(defaultEnd.getFullYear() + 1);
    const endDate = dto.endDate ? new Date(dto.endDate) : defaultEnd;
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
      throw new BadRequestException(
        'Valid policy start and end dates are required',
      );
    }
    if (endDate < startDate) {
      throw new BadRequestException(
        'Policy end date cannot be before policy start date',
      );
    }

    const actorId = actor.userId || (actor as any).id;

    return this.prisma.$transaction(async (tx) => {
      const quote = await tx.quotation.findUnique({
        where: { id: quotationId },
        include: {
          contact: true,
          account: true,
          lead: true,
          agent: { select: { id: true, userId: true } },
          policy: true,
          motorInspection: true,
          proposal: true,
          motorDocuments: true,
          case: { select: { id: true, selectedQuoteId: true } },
        },
      });

      if (!quote) {
        throw new NotFoundException(`Quotation ${quotationId} not found`);
      }

      const actorCompanyId = actor.companyId || actor.organizationId;
      if (
        actorCompanyId &&
        quote.companyId &&
        quote.companyId !== actorCompanyId
      ) {
        throw new ForbiddenException(
          'Cross-organization policy issuance is strictly prohibited: Quotation does not belong to your company.',
        );
      }

      // P0 INVARIANT: Policy issuance must be for the case-selected quotation.
      if (quote.case && quote.case.selectedQuoteId !== quotationId) {
        throw new BadRequestException(
          `SELECTED_QUOTE_INVARIANT_VIOLATION: Policy issuance must be for the case-selected quotation (selectedQuoteId: ${quote.case.selectedQuoteId}). Cannot issue policy for an unselected quotation (${quotationId}).`,
        );
      }

      // Maker-Checker Separation of Duties: Quotation creator/agent cannot issue their own policy
      const isAdmin =
        actor.role === RoleType.ADMIN ||
        (actor as any).role === 'ADMIN';
      if (!isAdmin) {
        const salesAgentUserId = quote.agent?.userId;
        const isBackOffice =
          actor.role === RoleType.BACK_OFFICE ||
          (actor as any).role === 'BACK_OFFICE';

        // An independent sales agent was assigned to this quotation, and Back Office is acting as checker
        const isBackOfficeWithIndependentAgent = Boolean(
          isBackOffice &&
            ((salesAgentUserId && salesAgentUserId !== actorId) ||
              (quote.agentId && quote.agentId !== actorId)),
        );

        // Or Back Office / Ops / Agent is performing offline manual policy entry with payment confirmation
        const isManualEntryWithConfirmation = Boolean(
          dto.actualPolicyNumber && dto.confirmPaymentReceived,
        );

        // Or the quotation has already been formally approved by underwriting / back-office,
        // fulfilling the maker-checker requirement prior to issuance
        const isQuotationUnderwriterApproved =
          quote.status === 'APPROVED' ||
          String(quote.workflowState || '').toUpperCase() === 'PROPOSAL_APPROVED' ||
          String((quote.motorMetadata as any)?.workflowStatus || '').toUpperCase() === 'PROPOSAL_APPROVED';

        const isExemptFromMakerChecker =
          isBackOfficeWithIndependentAgent ||
          isManualEntryWithConfirmation ||
          isQuotationUnderwriterApproved;

        if (
          !isExemptFromMakerChecker &&
          ((salesAgentUserId && salesAgentUserId === actorId) ||
            (quote.agentId && quote.agentId === actorId) ||
            (quote.createdById && quote.createdById === actorId))
        ) {
          throw new ForbiddenException(
            'Maker-checker violation: Quotation creator or assigned sales agent cannot issue policies for their own quotations before back-office approval.',
          );
        }
      }

      if (quote.policy) {
        // Crash recovery: Policy already created in previous attempt, reconcile state safely
        const policyPrem = Number(quote.policy.premiumAmount);
        const quotePrem = Number(quote.totalPremium);
        if (Math.abs(policyPrem - quotePrem) > 0.02) {
          await tx.quotation.update({
            where: { id: quote.id },
            data: { workflowState: 'ISSUANCE_MANUAL_REVIEW' as any },
          });
          throw new ConflictException(
            'CRASH_RECOVERY_MISMATCH: Existing policy financial mismatch for quotation, requires manual review',
          );
        }
        const businessToday = this.policyDateService.getBusinessToday();
        const effectiveStart = this.policyDateService.toBusinessDate(
          quote.policy.startDate || new Date(),
        );
        const finalState =
          effectiveStart <= businessToday ? 'ACTIVE' : 'POLICY_ISSUED';
        await tx.quotation.update({
          where: { id: quote.id },
          data: {
            workflowState: finalState as any,
            issuanceStatus: 'ISSUED',
            status: 'CONVERTED_TO_POLICY',
          },
        });
        return quote.policy;
      }

      if (quote.workflowState === 'ISSUANCE_IN_PROGRESS') {
        const existingPolicy = await tx.policy.findFirst({
          where: { quotationId: quote.id },
        });
        if (existingPolicy) {
          if (existingPolicy.companyId !== quote.companyId) {
            throw new ConflictException(
              'CRASH_RECOVERY_MISMATCH: Policy company mismatch',
            );
          }
          const policyPrem = Number(existingPolicy.premiumAmount);
          const quotePrem = Number(quote.totalPremium);
          if (Math.abs(policyPrem - quotePrem) > 0.02) {
            await tx.quotation.update({
              where: { id: quote.id },
              data: { workflowState: 'ISSUANCE_MANUAL_REVIEW' as any },
            });
            throw new ConflictException(
              'CRASH_RECOVERY_MISMATCH: Existing policy financial mismatch for quotation, requires manual review',
            );
          }
          const businessToday = this.policyDateService.getBusinessToday();
          const effectiveStart = this.policyDateService.toBusinessDate(
            existingPolicy.startDate || new Date(),
          );
          const finalState =
            effectiveStart <= businessToday ? 'ACTIVE' : 'POLICY_ISSUED';
          await tx.quotation.update({
            where: { id: quote.id },
            data: {
              workflowState: finalState as any,
              issuanceStatus: 'ISSUED',
              status: 'CONVERTED_TO_POLICY',
            },
          });
          return existingPolicy;
        }

        const lockAge = Date.now() - new Date(quote.updatedAt).getTime();
        const LOCK_TTL_MS = 5 * 60 * 1000;
        if (lockAge < LOCK_TTL_MS) {
          throw new ConflictException(
            'ISSUANCE_IN_PROGRESS: Policy issuance is currently in progress. Please wait for completion or lock expiration.',
          );
        }
        await tx.quotation.update({
          where: { id: quote.id },
          data: { workflowState: 'ISSUANCE_PENDING' as any },
        });
      }

      // Reconcile or retrieve payment record upfront
      let paymentRecord = await tx.motorPaymentRecord.findUnique({
        where: { quotationId },
      });

      const isBackOfficeOrAdmin =
        actor.role === RoleType.BACK_OFFICE ||
        actor.role === RoleType.ADMIN ||
        (actor as any).role === 'BACK_OFFICE' ||
        (actor as any).role === 'ADMIN';

      // Offline / Back Office manual issuance: auto-reconcile payment if Back Office confirmed payment receipt
      if (
        (!paymentRecord || paymentRecord.status !== 'PAID') &&
        dto.actualPolicyNumber &&
        (dto.confirmPaymentReceived || dto.paymentReference) &&
        typeof (tx.motorPaymentRecord as any)?.upsert === 'function'
      ) {
        const rawRef = dto.paymentReference?.trim() || '';
        const rawRefUpper = rawRef.toUpperCase();
        const rawMethodUpper = (dto.paymentMethod || '').trim().toUpperCase();

        const isCash =
          rawMethodUpper === 'CASH' ||
          rawRefUpper === 'CASH' ||
          rawRefUpper === 'HAND CASH' ||
          rawRefUpper === 'BY CASH' ||
          rawRefUpper === 'PAID IN CASH' ||
          rawRefUpper === 'COUNTER CASH';

        const paymentMethod = isCash
          ? 'Cash'
          : dto.paymentMethod || 'OFFLINE_INSURER_DIRECT';

        const refNo = isCash
          ? (rawRef &&
            !['CASH', 'HAND CASH', 'BY CASH', 'PAID IN CASH', 'COUNTER CASH'].includes(rawRefUpper)
              ? rawRef
              : `CASH-${quote.quotationCode || dto.actualPolicyNumber.trim() || quote.id.slice(0, 8)}`)
          : rawRef || `MANUAL-${dto.actualPolicyNumber.trim()}`;

        paymentRecord = await tx.motorPaymentRecord.upsert({
          where: { quotationId },
          create: {
            companyId: quote.companyId,
            quotationId,
            amount: quote.totalPremium,
            status: 'PAID',
            paymentMethod,
            referenceNumber: refNo,
            paidAt: new Date(),
            recordedById: actorId,
          },
          update: {
            status: 'PAID',
            amount: quote.totalPremium,
            paymentMethod,
            referenceNumber: refNo,
            paidAt: new Date(),
          },
        });
      }

      const isPaid = paymentRecord?.status === 'PAID';
      const validWorkflowStates = ['PAYMENT_DONE', 'ISSUANCE_PENDING'];

      if (!validWorkflowStates.includes(quote.workflowState as string)) {
        if (
          isPaid ||
          ['ACCEPTED', 'APPROVED', 'PROPOSAL_APPROVED', 'PAYMENT_UNDER_PROCESS'].includes(
            quote.workflowState as string,
          ) ||
          ['ACCEPTED', 'APPROVED'].includes(quote.status as string)
        ) {
          await tx.quotation.update({
            where: { id: quote.id },
            data: { workflowState: 'ISSUANCE_PENDING' as any },
          });
        } else {
          throw new ConflictException(
            `Quotation is not in PAYMENT_DONE or ISSUANCE_PENDING state (Current: ${quote.workflowState})`,
          );
        }
      }

      if (!quote.calculationSnapshot) {
        throw new ConflictException(
          'Authoritative calculation snapshot is required before issuance',
        );
      }

      const snapshot = (quote.calculationSnapshot as Record<string, any>) || {};
      if (!snapshot.calculationVersion) {
        throw new ConflictException(
          'Authoritative calculationVersion is required and must be valid before issuance',
        );
      }
      if (!snapshot.rateConfigurationVersion && !snapshot.rateConfig) {
        throw new ConflictException(
          'Authoritative rateConfigurationVersion is required and must be valid before issuance',
        );
      }
      const snapTotalVal =
        snapshot.totalPremium !== undefined
          ? snapshot.totalPremium
          : snapshot.outputs?.totalPremium;
      if (snapTotalVal !== undefined) {
        const snapTotalNum = Number(snapTotalVal);
        const quoteTotalNum = Number(quote.totalPremium);
        if (Math.abs(snapTotalNum - quoteTotalNum) > 0.02) {
          throw new ConflictException(
            `Quotation total (${quoteTotalNum}) does not match authoritative calculation snapshot total (${snapTotalNum})`,
          );
        }
      }
      const metadata = (quote.motorMetadata as Record<string, any>) || {};
      const quoteInputHash = (quote as any).inputHash || metadata.inputHash;
      if (
        snapshot.inputHash &&
        quoteInputHash &&
        snapshot.inputHash !== quoteInputHash
      ) {
        throw new ConflictException(
          'Quotation inputHash does not match snapshot inputHash. Calculation is stale.',
        );
      }

      // ─── Inside-Transaction 6-Gate Checks (PAY-003) ───────────────────────
      // Gate 1: Calculation Snapshot & Tariff Valid (verified above)

      // Extract PAN from DTO or quote proposer metadata if available
      const suppliedPan =
        dto.customerPan?.trim() ||
        (quote.motorMetadata as any)?.proposerDetails?.panNumber?.trim() ||
        (quote.calculationSnapshot as any)?.inputs?.panNumber?.trim();

      // Update PAN on contact if supplied
      if (suppliedPan && quote.contact) {
        if (quote.contact.panNumber !== suppliedPan) {
          await tx.contact.update({
            where: { id: quote.contact.id },
            data: { panNumber: suppliedPan },
          });
          quote.contact.panNumber = suppliedPan;
        }
      }

      // Gate 2: Customer KYC Gate (PAN details are now optional; block only if KYC is rejected)
      if (quote.account?.kycStatus === 'REJECTED') {
        throw new ConflictException(
          'Policy issuance blocked: Customer KYC has been rejected.',
        );
      }

      // Gate 3: Vehicle Inspection Gate
      if (metadata.inspectionRequired || quote.motorInspection) {
        const inspectionStatus = quote.motorInspection?.status;

        if (
          inspectionStatus === InspectionStatus.SUBMITTED_FOR_REVIEW &&
          isBackOfficeOrAdmin &&
          quote.motorInspection
        ) {
          // Authoritative Underwriting Sign-Off: Back Office / Admin policy issuance approves submitted inspection
          await tx.motorInspection.update({
            where: { id: quote.motorInspection.id },
            data: {
              status: InspectionStatus.COMPLETED,
              completedAt: new Date(),
            },
          });
        } else if (
          inspectionStatus !== InspectionStatus.COMPLETED &&
          inspectionStatus !== InspectionStatus.WAIVED
        ) {
          throw new ConflictException(
            `Policy issuance blocked: Mandatory vehicle inspection is in '${inspectionStatus || 'PENDING'}' status. Inspection must be COMPLETED or WAIVED before policy can be issued.`,
          );
        }
      }

      // Gate 4: Customer Acceptance & Proposal Approval Gate
      if (
        quote.status === 'DRAFT' ||
        quote.status === 'REJECTED' ||
        quote.status === 'EXPIRED'
      ) {
        throw new ConflictException(
          `Policy issuance blocked: Quotation must be accepted before issuance (Current status: ${quote.status}).`,
        );
      }

      if (quote.proposal && quote.proposal.status !== 'APPROVED') {
        throw new ConflictException(
          `Policy issuance blocked: Insurance proposal has not been approved (Current status: ${quote.proposal.status}).`,
        );
      }

      // Gate 5: Payment Reconciled Gate
      if (!paymentRecord || paymentRecord.status !== 'PAID') {
        throw new ConflictException(
          'Policy issuance blocked: Authoritative payment must be verified as PAID before issuance',
        );
      }
      const paidAmountNum = Number(paymentRecord.amount || 0);
      const payableAmountNum = Number(quote.totalPremium);
      if (Math.abs(paidAmountNum - payableAmountNum) > 0.02) {
        throw new ConflictException(
          `Policy issuance blocked: Reconciled payment amount (${paidAmountNum}) must exactly equal authoritative payable premium (${payableAmountNum})`,
        );
      }

      // Gate 6: Mandatory Documents Gate & Policy PDF Validation (REQ-2)
      if (quote.motorDocuments && quote.motorDocuments.length > 0) {
        const hasUnverifiedDocs = quote.motorDocuments.some(
          (doc) => doc.verificationStatus !== 'VERIFIED',
        );
        if (hasUnverifiedDocs) {
          throw new ConflictException(
            'Policy issuance blocked: Vehicle & policy documents pending Back Office verification.',
          );
        }
      }

      // REQ-2: Policy PDF Validation — Policy PDF is strictly mandatory before completion/issuance
      const existingPolicyDoc =
        (quote as any).documents?.find(
          (d: any) =>
            (d.documentType === 'POLICY_DOCUMENT' || d.documentType === 'POLICY_SCHEDULE') &&
            d.fileKey,
        ) ||
        ((quote as any).motorDocuments as any[])?.find(
          (d: any) =>
            (d.documentType === 'POLICY_DOCUMENT' || d.documentType === 'POLICY_SCHEDULE') &&
            d.fileKey,
        );

      const policyPdfKey = dto.documentFileKey?.trim() || existingPolicyDoc?.fileKey;
      if (!policyPdfKey) {
        throw new BadRequestException(
          'Policy issuance blocked: Official policy schedule PDF document is mandatory before policy can be completed or issued. Please upload the policy PDF.',
        );
      }

      // ─── Numbering & Authoritative Premium ─────────────────────────────────
      const policyNumber =
        dto.actualPolicyNumber?.trim() ||
        (await this.numberingEngine.generateNext('POLICY', tx));

      // ─── Fast Preemptive Check for Existing Policy or Policy Number ───────
      const existingPolicyConflict = await tx.policy.findFirst({
        where: {
          OR: [
            { quotationId: quote.id },
            { policyNumber },
            { actualPolicyNumber: policyNumber },
          ],
        },
        select: {
          id: true,
          policyNumber: true,
          actualPolicyNumber: true,
          quotationId: true,
        },
      });

      if (existingPolicyConflict) {
        if (existingPolicyConflict.quotationId === quote.id) {
          throw new ConflictException({
            code: 'POLICY_ALREADY_EXISTS',
            policyId: existingPolicyConflict.id,
            policyNumber: existingPolicyConflict.policyNumber,
            message: `A policy has already been issued for this quotation (${existingPolicyConflict.policyNumber}).`,
          });
        }
        const collNum = existingPolicyConflict.actualPolicyNumber || existingPolicyConflict.policyNumber;
        throw new ConflictException({
          code: 'POLICY_NUMBER_ALREADY_EXISTS',
          policyId: existingPolicyConflict.id,
          policyNumber: collNum,
          message: `Policy number "${policyNumber}" is already in use by policy ${collNum}. Please enter the correct unique policy schedule number.`,
        });
      }

      // Authoritative financial value from server calculation — client overrides strictly ignored
      const actualPremium = quote.totalPremium;

      const inputs = snapshot.inputs || {};
      const policyType = quote.policyType || inputs.policyType || 'PACKAGE_COMPREHENSIVE';
      const tenure = Number(inputs.tpTenure || quote.policyTenure || 1);

      // Central authoritative date calculation via MotorPolicyDateService
      const calculatedDates = this.policyDateService.calculateMotorDates({
        vehicleStatus: inputs.vehicleStatus || (quote as any).vehicleStatus,
        vehicleCategory: quote.vehicleCategory || inputs.vehicleCategory,
        policyType,
        policyTenure: tenure,
        previousExpiryDate: inputs.previousPolicyExpiryDate || inputs.previousExpiryDate,
        requestedStartDate: dto.startDate,
      });

      const odStart = dto.odStartDate ? new Date(dto.odStartDate) : new Date(calculatedDates.odStartDate);
      const odExpiry = dto.odExpiryDate
        ? new Date(dto.odExpiryDate)
        : dto.endDate
          ? new Date(dto.endDate)
          : new Date(calculatedDates.odEndDate);
      const tpStart = dto.tpStartDate ? new Date(dto.tpStartDate) : new Date(calculatedDates.tpStartDate);
      const tpExpiry = dto.tpExpiryDate
        ? new Date(dto.tpExpiryDate)
        : dto.endDate
          ? new Date(dto.endDate)
          : new Date(calculatedDates.tpEndDate);

      const effectiveExpiry = dto.endDate
        ? new Date(dto.endDate)
        : new Date(calculatedDates.effectiveEndDate);

      const normalizedReg = dto.registrationNumber
        ? dto.registrationNumber.toUpperCase().replace(/[\s\-\.]/g, '')
        : quote.registrationNumber
          ? quote.registrationNumber.toUpperCase().replace(/[\s\-\.]/g, '')
          : undefined;

      // Enforce single active policy issuance invariant per vehicle while exempting valid renewals
      let matchedRenewalPredecessorId: string | null = null;
      if (normalizedReg && normalizedReg !== 'NEW') {
        const activeWhere: Prisma.PolicyWhereInput = {
          deletedAt: null,
          ...(quote.companyId ? { companyId: quote.companyId } : {}),
          quotationId: { not: quote.id },
          ...(quote.renewalOfPolicyId ? { id: { not: quote.renewalOfPolicyId } } : {}),
          status: { in: ['ACTIVE', 'ISSUED', 'PENDING_RENEWAL'] },
          expiryDate: { gt: new Date() },
          OR: [
            { quotation: { registrationNumber: { equals: normalizedReg, mode: 'insensitive' } } },
            { vehicle: { registrationNumber: { equals: normalizedReg, mode: 'insensitive' } } },
          ],
        };

        const activePolicies =
          typeof (tx.policy as any)?.findMany === 'function'
            ? await tx.policy.findMany({
                where: activeWhere,
                select: { id: true, policyNumber: true, actualPolicyNumber: true, expiryDate: true },
              })
            : await tx.policy
                .findFirst({
                  where: activeWhere,
                  select: { id: true, policyNumber: true, actualPolicyNumber: true, expiryDate: true },
                })
                .then((p) => (p ? [p] : []));

        const newPolicyStartBusinessDate = this.policyDateService.toBusinessDate(
          dto.startDate ? startDate : calculatedDates.effectiveStartDate,
        );
        const nowMs = Date.now();

        for (const existingActivePolicy of activePolicies) {
          const expBusinessDate = this.policyDateService.toBusinessDate(
            existingActivePolicy.expiryDate,
          );
          const daysRemaining = Math.ceil(
            (new Date(existingActivePolicy.expiryDate).getTime() - nowMs) /
              (1000 * 60 * 60 * 24),
          );
          const isUnlinkedNonOverlappingRenewal =
            !quote.renewalOfPolicyId &&
            daysRemaining <= 90 &&
            this.policyDateService.isAfter(newPolicyStartBusinessDate, expBusinessDate);

          if (isUnlinkedNonOverlappingRenewal && !matchedRenewalPredecessorId) {
            matchedRenewalPredecessorId = existingActivePolicy.id;
            continue;
          }

          const pNum = existingActivePolicy.actualPolicyNumber || existingActivePolicy.policyNumber;
          const expDate = new Date(existingActivePolicy.expiryDate);
          const day = String(expDate.getDate()).padStart(2, '0');
          const month = String(expDate.getMonth() + 1).padStart(2, '0');
          const year = expDate.getFullYear();
          const expStr = `${day}/${month}/${year}`;
          throw new ConflictException({
            code: 'VEHICLE_POLICY_ALREADY_RUNNING',
            policyId: existingActivePolicy.id,
            policyNumber: pNum,
            message: `Vehicle ${normalizedReg} already has an active policy issued (${pNum}, expires ${expStr}). Cannot issue a duplicate policy.`,
          });
        }
      }

      // Handle vehicle details & vehicle code generation
      const quoteMeta = (quote.motorMetadata as any) || {};
      const quoteVehicleDetails = quoteMeta.vehicleDetails || {};
      const rtoLoc =
        (dto as any).rtoLocation ||
        quoteVehicleDetails.rtoLocation ||
        quoteVehicleDetails.rtoCode ||
        quoteMeta.rtoLocation ||
        undefined;

      let vehicleId = quote.vehicleId;
      if (vehicleId) {
        if (
          dto.chassisNumber ||
          dto.engineNumber ||
          normalizedReg ||
          dto.makeModel ||
          dto.manufactureYearMonth ||
          rtoLoc
        ) {
          await tx.vehicle.update({
            where: { id: vehicleId },
            data: {
              chassisNumber: dto.chassisNumber || undefined,
              engineNumber: dto.engineNumber || undefined,
              registrationNumber: normalizedReg || undefined,
              makeModel: dto.makeModel || undefined,
              manufactureYearMonth: dto.manufactureYearMonth || undefined,
              rtoLocation: rtoLoc || undefined,
            },
          });
        }
      } else if (dto.chassisNumber || dto.engineNumber || normalizedReg) {
        const vehicleCode = await this.numberingEngine.generateNext(
          'VEHICLE',
          tx,
        );
        const createdVehicle = await tx.vehicle.create({
          data: {
            vehicleCode,
            category: (quote.vehicleCategory as any) || 'PRIVATE_CAR',
            registrationNumber: normalizedReg,
            chassisNumber: dto.chassisNumber,
            engineNumber: dto.engineNumber,
            makeModel: dto.makeModel,
            manufactureYearMonth: dto.manufactureYearMonth,
            rtoLocation: rtoLoc || null,
            contactId: quote.contactId,
            customerId: quote.lead?.customerId || null,
            createdById: actorId,
          },
        });
        vehicleId = createdVehicle.id;
        await tx.quotation.update({
          where: { id: quote.id },
          data: {
            vehicleId: createdVehicle.id,
            registrationNumber: normalizedReg,
          },
        });
      }

      // ─── Determine Immediate ACTIVE vs Scheduled POLICY_ISSUED ───────────
      const businessToday = this.policyDateService.getBusinessToday();
      const effectiveStart = this.policyDateService.toBusinessDate(startDate);
      const isEffectiveImmediately = effectiveStart <= businessToday;
      const initialPolicyStatus = isEffectiveImmediately ? 'ACTIVE' : 'ISSUED';
      const finalWorkflowState = isEffectiveImmediately ? 'ACTIVE' : 'POLICY_ISSUED';

      // Auto-resolve customerId from quote or contact migration link
      let customerId = (quote as any).customerId;
      if (!customerId && quote.contactId && tx.customer?.findFirst) {
        const customer = await tx.customer.findFirst({
          where: { contactId: quote.contactId },
          select: { id: true },
        });
        if (customer) {
          customerId = customer.id;
        }
      }

      // ── Module A: Mandatory Structured Address Enforcement (DEC-06) ──
      let addressSnapshotData: any = {};
      if (this.addressResolver) {
        const addressRes = await this.addressResolver.resolveAddress(
          quote.id,
          dto.structuredAddress || dto.address || dto.customerAddress,
        );
        if (!addressRes.isValid) {
          throw new BadRequestException({
            code: 'POLICY_ADDRESS_REQUIRED',
            message: `Policy issuance requires a complete structured customer address. Missing: ${addressRes.missingFields.join(', ')}`,
            missingFields: addressRes.missingFields,
          });
        }
        addressSnapshotData = {
          addressLine1: addressRes.address.addressLine1,
          addressLine2: addressRes.address.addressLine2 || null,
          landmark: addressRes.address.landmark || null,
          locality: addressRes.address.locality || null,
          city: addressRes.address.city,
          district: addressRes.address.district || null,
          state: addressRes.address.state,
          stateCode: addressRes.address.stateCode || null,
          pincode: addressRes.address.pincode,
          country: addressRes.address.country || 'India',
          addressSource: addressRes.addressSource,
          addressCapturedAt: addressRes.addressCapturedAt,
          addressSnapshot: addressRes.address as any,
        };
      }

      // ── Module B: Optional Agent POS attribution with insurer-specific validation ──
      let posSnapshotData: any = {};
      const requestedPosId = dto.posPartnerId;
      if (requestedPosId) {
        if (!this.posEligibilityService) {
          throw new BadRequestException('Agent POS validation is unavailable. Retry without POS attribution or contact an administrator.');
        }
        const posEligibility = await this.posEligibilityService.assertEligibleForIssuance({
          posPartnerId: requestedPosId,
          companyId: quote.companyId,
          policyInsurerName: quote.insurerName,
          productType: 'MOTOR',
        });
        posSnapshotData = {
          posPartnerId: posEligibility.partner.id,
          posInsurerMappingId: posEligibility.mapping?.id || null,
          distributionChannel: 'POS',
          posCodeSnapshot: posEligibility.partner.posCode,
          posNameSnapshot: posEligibility.partner.name,
          insurerCodeSnapshot: posEligibility.insurer?.code || null,
          insurerNameSnapshot: posEligibility.insurer?.name || quote.insurerName || null,
          insurerPartnerCodeSnapshot: posEligibility.mapping?.insurerPartnerCode || null,
          insurerPospIdSnapshot: posEligibility.mapping?.insurerPospId || null,
        };
      }
      if (!requestedPosId) {
        posSnapshotData = { distributionChannel: 'DIRECT' };
      }

      // ─── Create Policy with Concurrency Handling (P2002 -> 409) ───────────
      let policy: any;
      try {
        policy = await tx.policy.create({
          data: {
            companyId: quote.companyId,
            policyNumber,
            actualPolicyNumber: policyNumber,
            quotationId: quote.id,
            // Preserve the insurer chosen on the saved quotation as an immutable
            // issuance-time snapshot; the Policy model does not have a direct
            // insurer relation, so this field is the canonical displayed insurer.
            insurerNameSnapshot: quote.insurerName,
            renewedFromPolicyId: quote.renewalOfPolicyId || matchedRenewalPredecessorId || undefined,
            agentId: quote.agentId || null,
            agentExternalCodeId: quote.agentExternalCodeId || null,
            contactId: quote.contactId,
            customerId: customerId || undefined,
            accountId: quote.accountId || undefined,
            status: initialPolicyStatus as any,
            premiumAmount: quote.totalPremium,
            effectiveDate: startDate,
            expiryDate: effectiveExpiry,
            policyTenure: tenure,
            issueDate: new Date(),
            startDate,
            endDate,
            odStartDate: odStart,
            odExpiryDate: odExpiry,
            tpStartDate: tpStart,
            tpExpiryDate: tpExpiry,
            actualPremium,
            paymentStatus: 'SUCCESS',
            documentComplianceStatus: 'VERIFIED' as any,
            vehicleId: vehicleId || quote.vehicleId || undefined,
            vehicleCategory: quote.vehicleCategory || undefined,
            policyType: policyType || undefined,
            motorMetadata: quote.motorMetadata || undefined,
            activeTpInsurer: quote.activeTpInsurer || undefined,
            activeTpPolicyNumber: quote.activeTpPolicyNumber || undefined,
            activeTpExpiryDate: quote.activeTpExpiryDate || undefined,
            createdById: actorId,
            updatedById: actorId,
            ...addressSnapshotData,
            ...posSnapshotData,
          },
        });

        // REQ-2: Persist policy PDF document and link issuedPolicyDocumentId
        if (tx.policyDocument?.create) {
          let policyDoc = tx.policyDocument?.findFirst
            ? await tx.policyDocument.findFirst({
                where: { policyId: policy.id, fileKey: policyPdfKey },
              })
            : null;

          if (!policyDoc) {
            policyDoc = await tx.policyDocument.create({
              data: {
                policyId: policy.id,
                documentType: 'POLICY_DOCUMENT',
                fileKey: policyPdfKey,
                fileName: dto.documentFileName || `Policy_${policyNumber}.pdf`,
                fileSize: dto.documentFileSize || 0,
              },
            });
          }

          await tx.policy.update({
            where: { id: policy.id },
            data: {
              issuedPolicyDocumentId: policyDoc.id,
              documentComplianceStatus: 'VERIFIED',
            },
          });
          policy.issuedPolicyDocumentId = policyDoc.id;
          policy.documentComplianceStatus = 'VERIFIED';
        }

        // Link the authoritative uploaded Document directly to the newly issued policy
        // and clean up any superseded draft uploads created during prior failed attempts for this quotation
        if (tx.document?.updateMany) {
          await tx.document.updateMany({
            where: { storageKey: policyPdfKey },
            data: { entityId: policy.id, entityType: 'POLICY' },
          });

          await tx.document.updateMany({
            where: {
              entityId: quote.id,
              entityType: 'QUOTATION',
              storageKey: { not: policyPdfKey },
              OR: [
                { name: { startsWith: 'Issued Motor Policy' } },
                { metadata: { path: ['category'], equals: 'MOTOR_POLICY_SCHEDULE' } },
              ],
            },
            data: { deletedAt: new Date() },
          });
        }

        // Link any pre-issued quotation invoices directly to the new policy
        if (tx.invoice?.updateMany) {
          await tx.invoice.updateMany({
            where: { entityId: quote.id, entityType: 'POLICY' },
            data: { entityId: policy.id },
          });
        }
      } catch (err: any) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          // In PostgreSQL, once an error occurs in a transaction, 'tx' is in an aborted state.
          // Any query on 'tx' will fail with error 25P02 ("current transaction is aborted").
          // Safe lookup via this.prisma (outside the transaction) to determine details:
          let existingPolicyId: string | undefined;
          let collisionMessage = `Policy number "${policyNumber}" is already in use or a policy already exists for this quotation.`;
          try {
            const existing = await this.prisma.policy.findFirst({
              where: {
                OR: [
                  { quotationId: quote.id },
                  { policyNumber },
                  { actualPolicyNumber: policyNumber },
                ],
              },
              select: { id: true, policyNumber: true, actualPolicyNumber: true, quotationId: true },
            });
            if (existing) {
              existingPolicyId = existing.id;
              if (existing.quotationId === quote.id) {
                collisionMessage = `A policy has already been issued for this quotation (${existing.policyNumber}).`;
              } else {
                const collNum = existing.actualPolicyNumber || existing.policyNumber;
                collisionMessage = `Policy number "${policyNumber}" is already in use by policy ${collNum}. Please enter the correct unique policy schedule number.`;
              }
            }
          } catch {
            // If connection pool lookup fails, preserve clean 409 Conflict with collisionMessage
          }

          throw new ConflictException({
            code: 'POLICY_ALREADY_EXISTS',
            policyId: existingPolicyId,
            policyNumber,
            message: collisionMessage,
          });
        }
        throw err;
      }

      if (dto.nomineeName?.trim()) {
        const parts = dto.nomineeName.trim().split(' ');
        const firstName = parts[0] || 'Nominee';
        const lastName = parts.slice(1).join(' ') || 'Primary';
        await tx.policyNominee.create({
          data: {
            policyId: policy.id,
            firstName,
            lastName,
            relation: dto.nomineeRelation || 'Spouse',
            percentage: 100,
          },
        });
      }

      await tx.policyHistory.create({
        data: {
          policyId: policy.id,
          status: initialPolicyStatus as any,
          comments: `Motor policy issued from quotation ${quote.quotationCode} by ${actor.role}.`,
          createdById: actorId,
        },
      });

      await tx.quotation.update({
        where: { id: quote.id },
        data: {
          issuanceStatus: 'ISSUED',
          status: 'CONVERTED_TO_POLICY',
          workflowState: finalWorkflowState as any,
          updatedById: actorId,
        },
      });

      await tx.quotationHistory.create({
        data: {
          quotationId: quote.id,
          status: 'CONVERTED_TO_POLICY',
          comments: `Motor policy ${policy.policyNumber} issued by ${actor.role}.`,
          createdById: actorId,
        },
      });

      // Predecessor Policy Lifecycle (R-19): Transition predecessor policy to RENEWED,
      // record canonical PolicyRenewal history, and close renewal tasks in one transaction.
      const predecessorPolicyId =
        quote.renewalOfPolicyId || policy.renewedFromPolicyId || matchedRenewalPredecessorId;
      if (predecessorPolicyId && typeof tx.policy?.update === 'function') {
        const predecessor = await tx.policy.findUnique({
          where: { id: predecessorPolicyId },
          select: { id: true, policyNumber: true, status: true, expiryDate: true, odExpiryDate: true },
        });
        if (predecessor) {
          await tx.policy.update({
            where: { id: predecessorPolicyId },
            data: {
              status: PolicyStatus.RENEWED,
              updatedById: actorId,
            },
          });

          if (typeof tx.policyRenewal?.create === 'function') {
            const latestRenewal =
              typeof tx.policyRenewal.findFirst === 'function'
                ? await tx.policyRenewal.findFirst({
                    where: { policyId: predecessorPolicyId },
                    orderBy: { renewalNumber: 'desc' },
                    select: { renewalNumber: true },
                  })
                : null;
            await tx.policyRenewal.create({
              data: {
                policyId: predecessorPolicyId,
                renewalNumber: (latestRenewal?.renewalNumber ?? 0) + 1,
                previousExpiry: predecessor.odExpiryDate || predecessor.expiryDate || startDate,
                newExpiry: effectiveExpiry,
                premiumAmount: quote.totalPremium,
              },
            });
          }

          if (typeof tx.policyHistory?.create === 'function') {
            await tx.policyHistory.create({
              data: {
                policyId: predecessorPolicyId,
                status: PolicyStatus.RENEWED,
                comments: `Predecessor policy transitioned to RENEWED upon issuance of successor renewal policy ${policy.policyNumber}.`,
                createdById: actorId,
              },
            });
          }

          // Complete any active renewal tasks for the predecessor policy
          if (typeof tx.renewalTask?.updateMany === 'function') {
            await tx.renewalTask.updateMany({
              where: {
                policyId: predecessorPolicyId,
                status: { not: 'COMPLETED' },
              },
              data: {
                status: 'COMPLETED',
              },
            });
          }
        }
      }

      if (quote.caseId) {
        await tx.motorQuotationCase.update({
          where: { id: quote.caseId },
          data: { status: 'ISSUED' },
        });
      }

      if (quote.leadId) {
        const fromLead = quote.lead?.currentWorkflowStep || 'PAYMENT';
        await tx.lead.update({
          where: { id: quote.leadId },
          data: {
            status: 'POLICY_ISSUED',
            currentWorkflowStep: 'ISSUED',
            updatedById: actorId,
          },
        });
        await tx.leadStageHistory.create({
          data: {
            leadId: quote.leadId,
            fromStage: fromLead,
            toStage: 'ISSUED',
            performedById: actorId,
            performerRole: actor.role,
            isOverride: false,
            prerequisitesMet: { quotationId: quote.id, policyId: policy.id },
            remarks: `Lead completed automatically after Motor policy issuance ${policy.policyNumber}.`,
          },
        });
      }

      // ─── Durable Renewal Scheduling (R-08/R-09: driven by per-product RenewalConfiguration) ──────
      const renewalConfig = await resolveRenewalConfiguration(tx, {
        ...policy,
        quotation: quote,
      });
      const renewalOffsets = renewalConfig.reminderOffsets;
      const renewalCycle = effectiveExpiry.getFullYear();

      for (const offset of renewalOffsets) {
        const scheduledFor = new Date(effectiveExpiry);
        scheduledFor.setDate(scheduledFor.getDate() - offset);

        await tx.renewalJob.upsert({
          where: {
            policyId_renewalCycle_offsetDays: {
              policyId: policy.id,
              renewalCycle,
              offsetDays: offset,
            },
          },
          create: {
            policyId: policy.id,
            renewalCycle,
            offsetDays: offset,
            scheduledFor,
            status: 'PENDING',
          },
          update: {
            scheduledFor,
          },
        });
      }

      let renewalAgentUserId =
        quote.agent?.userId ||
        quote.createdById ||
        quote.lead?.assignedToId ||
        actorId;

      if (renewalAgentUserId && typeof tx.user?.findUnique === 'function') {
        const userExists = await tx.user.findUnique({
          where: { id: renewalAgentUserId },
          select: { id: true },
        });
        if (!userExists) {
          renewalAgentUserId = actorId;
        }
      } else if (!renewalAgentUserId) {
        renewalAgentUserId = actorId;
      }

      // R-06 FIX: RenewalTask.dueDate is strictly the agentFollowUpDeadline (== effective policy expiry).
      // Reminder dispatch dates (effectiveExpiry - offsetDays) live strictly on RenewalJob.scheduledFor.
      if (typeof tx.renewalTask?.upsert === 'function') {
        await tx.renewalTask.upsert({
          where: {
            policyId_offsetDays: {
              policyId: policy.id,
              offsetDays: CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
            },
          },
          create: {
            policyId: policy.id,
            agentId: renewalAgentUserId,
            dueDate: effectiveExpiry,
            offsetDays: CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
            status: 'PENDING',
            priority: 'MEDIUM' as any,
          },
          update: {
            dueDate: effectiveExpiry,
            agentId: renewalAgentUserId,
          },
        });
      }

      await tx.auditLog.create({
        data: {
          action: AuditAction.CREATE,
          entity: 'Policy',
          entityId: policy.id,
          entityType: 'MOTOR_POLICY_ISSUANCE',
          performedById: actorId,
          userId: actorId,
          module: 'MOTOR',
          metadata: {
            quotationId: quote.id,
            leadId: quote.leadId,
            policyNumber: policy.policyNumber,
          },
        },
      });

      // ─── Transactional Outbox event for downstream integrations ───────────
      await tx.outboxEvent.upsert({
        where: { eventKey: `policy.issued:${policy.id}` },
        create: {
          eventKey: `policy.issued:${policy.id}`,
          aggregateType: 'POLICY',
          aggregateId: policy.id,
          eventType: 'policy.issued',
          payload: {
            policyId: policy.id,
            policyNumber: policy.policyNumber,
            quotationId: quote.id,
            contactId: quote.contactId,
            premiumAmount: quote.totalPremium,
            issuedAt: new Date().toISOString(),
          },
          status: 'PENDING',
          attempts: 0,
          maxAttempts: 5,
        },
        update: {},
      });

      return policy;
    });
  }
}
