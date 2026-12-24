import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../../database/prisma.service';
import { CreateMotorCaptureDto } from '../../dto/create-motor-capture.dto';
import type { RequestUser } from '../../../auth/decorators/current-user.decorator';
import { MotorCalculationService } from '../../../motor/services/motor-calculation.service';
import { MotorRuleEngineService } from '../../../motor/services/motor-rule-engine.service';
import { ContactsService } from '../../../contacts/services/contacts.service';
import { VehicleDataService } from '../../../motor/services/vehicle-data.service';
import { NumberingEngineService } from '../../../administration/services/numbering-engine/numbering-engine.service';
import { VehicleCategory } from '@prisma/client';
import { TenantResourceAuthorizationService } from '../../../auth/services/tenant-resource-authorization.service';
import { AgentIdentityResolverService } from '../../../agents/agent-identity-resolver.service';
import { CrmIdentityService } from '../../../crm-identity/services/crm-identity.service';
import { arePersonNamesCompatible } from '../../../../common/utils/identity-name.util';
import { Optional } from '@nestjs/common';

@Injectable()
export class CreateMotorQuotationCommand {
  constructor(
    private readonly prisma: PrismaService,
    private readonly motorCalculationService: MotorCalculationService,
    private readonly motorRuleEngineService: MotorRuleEngineService,
    private readonly contactsService: ContactsService,
    private readonly vehicleDataService: VehicleDataService,
    private readonly numberingEngine: NumberingEngineService,
    private readonly tenantAuthService: TenantResourceAuthorizationService,
    private readonly agentIdentityResolver: AgentIdentityResolverService,
    @Optional() private readonly crmIdentityService?: CrmIdentityService,
  ) {}

  async execute(dto: CreateMotorCaptureDto, user: RequestUser) {
    const companyId = user.companyId || (user as any).organizationId;
    if (!companyId) {
      throw new ForbiddenException(
        'Tenant organizational context is required to capture quotation',
      );
    }

    const selectedInsurer = dto.insurerName?.trim();
    if (!selectedInsurer || selectedInsurer.toLowerCase() === 'partner insurer') {
      throw new BadRequestException('Select a valid insurer before generating a Motor quotation');
    }
    let insurer: { id: string; name: string } | null = null;
    if (dto.insurerId) {
      insurer = await this.prisma.insurer.findFirst({
        where: { id: dto.insurerId, isActive: true },
        select: { id: true, name: true },
      });
    }

    if (!insurer) {
      let matchingInsurers = await this.prisma.insurer.findMany({
        where: {
          isActive: true,
          name: { equals: selectedInsurer, mode: 'insensitive' },
        },
        select: { id: true, name: true },
        take: 2,
      });

      if (matchingInsurers.length === 0 && selectedInsurer) {
        matchingInsurers = await this.prisma.insurer.findMany({
          where: {
            isActive: true,
            OR: [
              { name: { startsWith: selectedInsurer, mode: 'insensitive' } },
              { code: { equals: selectedInsurer.replace(/\s+/g, '_').toUpperCase() } },
            ],
          },
          select: { id: true, name: true },
          take: 2,
        });
      }

      if (matchingInsurers.length !== 1) {
        throw new BadRequestException(
          matchingInsurers.length === 0
            ? 'The selected insurer is not active in Insurer Master. Refresh the insurer list and select an active insurer.'
            : 'The selected insurer name is ambiguous in Insurer Master. Contact an administrator to resolve duplicate insurer names.',
        );
      }
      insurer = matchingInsurers[0];
    }

    // ── 0. Vehicle Duplicate Policy & Quotation Prevention ──
    // Existing cases may contain alternative insurer quotes for the same vehicle.
    // A renewal is already anchored to and validated against its predecessor policy below.
    // Do not let the generic duplicate check block either legitimate workflow.
    if (dto.registrationNumber && !dto.caseId && !dto.renewalOfPolicyId) {
      const vehicleCheck = await this.vehicleDataService.checkVehicleRunningPolicy(
        dto.registrationNumber,
        companyId,
      );
      if (vehicleCheck.hasExisting) {
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          errorCode: 'VEHICLE_POLICY_ALREADY_RUNNING',
          message: vehicleCheck.message,
          policyNumber: (vehicleCheck as any).policyNumber,
          quotationCode: vehicleCheck.quotationCode,
          renewalDate: vehicleCheck.renewalDate,
          formattedRenewalDate: vehicleCheck.formattedRenewalDate,
        });
      }
    }

    // A renewal quotation must be anchored to an existing policy in this tenant.
    // Multiple insurer alternatives may reference the same predecessor policy.
    let renewalPolicy: any = null;
    if (dto.renewalOfPolicyId) {
      renewalPolicy = await this.prisma.policy.findFirst({
        where: {
          id: dto.renewalOfPolicyId,
          companyId,
          deletedAt: null,
          status: { notIn: ['CANCELLED', 'DRAFT'] },
        },
        include: { vehicle: { select: { registrationNumber: true } } },
      });
      if (!renewalPolicy) {
        throw new NotFoundException('Renewal source policy was not found in the current company workspace');
      }
      if (dto.contactId && dto.contactId !== renewalPolicy.contactId) {
        throw new BadRequestException('Renewal quotation customer must match the predecessor policy customer');
      }
      if (dto.registrationNumber && renewalPolicy.vehicle?.registrationNumber) {
        const normalize = (value: string) => value.replace(/[^a-z0-9]/gi, '').toUpperCase();
        if (normalize(dto.registrationNumber) !== normalize(renewalPolicy.vehicle.registrationNumber)) {
          throw new BadRequestException('Renewal vehicle registration must match the predecessor policy');
        }
      }
    }

    // ── 1. Journey 1:1 Binding & Expiry Invariant (Section 3.1, A1, A2) ──
    let journey: any = null;
    if (dto.journeyId) {
      journey = await this.tenantAuthService.assertMotorJourneyAccess(dto.journeyId, user);

      // TTL check
      if (journey.expiresAt < new Date()) {
        throw new BadRequestException(
          'Motor journey has expired (24h TTL exceeded). Please start a new journey.',
        );
      }

      // A2: 1:1 binding constraint (One journey -> exactly ONE quotation)
      if (journey.quotationId) {
        throw new ConflictException(
          'Motor journey has already captured a quotation (1:1 constraint). Duplicate quote capture on the same journey is prohibited.',
        );
      }

      if (journey.status !== 'IN_PROGRESS' && journey.status !== 'ACTIVE') {
        throw new BadRequestException(
          `Motor journey is no longer in progress (${journey.status})`,
        );
      }
    }

    // ── 1.1 Tenant Resource Validation (Lead, Customer, Vehicle) ──
    if (dto.leadId) {
      await this.tenantAuthService.assertTenantResource('Lead', dto.leadId, user);
    }
    if (dto.customerId) {
      await this.tenantAuthService.assertTenantResource('Customer', dto.customerId, user);
    }
    if (dto.vehicleId) {
      await this.tenantAuthService.assertTenantResource('Vehicle', dto.vehicleId, user);
    }
    let activeCaseId = dto.caseId;
    let existingCase: any = null;
    if (activeCaseId) {
      existingCase = await this.prisma.motorQuotationCase.findFirst({
        where: { id: activeCaseId, companyId },
      });
      if (!existingCase) {
        throw new NotFoundException(
          `MotorQuotationCase '${activeCaseId}' not found or tenant access denied`,
        );
      }
      if (['CANCELLED', 'COMPLETED', 'ISSUED'].includes(existingCase.status)) {
        throw new BadRequestException(
          `Cannot create quotation for a ${existingCase.status} case '${activeCaseId}'`,
        );
      }
      if (existingCase.selectedQuoteId) {
        throw new ConflictException(
          'This case already has a selected insurer quotation. Deselect or reopen the case through the authorized case workflow before adding another alternative.',
        );
      }

      // The persisted case snapshot is authoritative for every insurer alternative.
      // Ignore client-side edits to customer/vehicle/previous-policy fields so the
      // user enters those details once and changes only the insurer/rating choice.
      if (dto.contactId && dto.contactId !== existingCase.contactId) {
        throw new BadRequestException('Alternative quotations must retain the case customer');
      }
      const normalizeRegistration = (value?: string | null) =>
        String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
      if (
        dto.registrationNumber &&
        existingCase.registrationNumber &&
        normalizeRegistration(dto.registrationNumber) !== normalizeRegistration(existingCase.registrationNumber)
      ) {
        throw new BadRequestException('Alternative quotations must retain the case vehicle registration');
      }
      dto.contactId = existingCase.contactId;
      dto.vehicleId = existingCase.vehicleId || dto.vehicleId;
      dto.registrationNumber = existingCase.registrationNumber || dto.registrationNumber;
      dto.proposerDetails = (existingCase.customerSnapshot as any) || dto.proposerDetails;
      dto.vehicleDetails = (existingCase.vehicleSnapshot as any) || dto.vehicleDetails;
      dto.previousPolicyDetails =
        (existingCase.previousPolicySnapshot as any) || dto.previousPolicyDetails;
    }

    // ── 2. Contact Resolution (Tenant-Scoped) ──
    const proposer = dto.proposerDetails || {};
    let contactId = dto.contactId || renewalPolicy?.contactId || undefined;
    if (contactId) {
      await this.tenantAuthService.assertTenantResource('Contact', contactId, user);
      const rawIncomingName = String(proposer['customerName'] || '').trim();
      if (
        rawIncomingName &&
        !dto.customerId &&
        !dto.caseId &&
        !dto.renewalOfPolicyId &&
        !dto.leadId
      ) {
        const linkedContact = await this.prisma.contact.findFirst({
          where: { id: contactId, companyId, deletedAt: null },
          select: { id: true, firstName: true, lastName: true },
        });
        if (
          linkedContact &&
          !this.isNameCompatible(linkedContact.firstName, linkedContact.lastName, rawIncomingName)
        ) {
          contactId = undefined;
        }
      }
    } else if (dto.leadId) {
      const lead = await this.prisma.lead.findFirst({
        where: { id: dto.leadId, companyId, deletedAt: null },
        select: { contactId: true },
      });
      contactId = lead?.contactId || undefined;
    }

    // MOTOR-0042: Server-side validation for mobile, email, PAN, and lead source
    if (proposer['mobileNumber']) {
      const cleanMobile = String(proposer['mobileNumber']).trim().replace(/\D/g, '');
      if (cleanMobile.length !== 10) {
        throw new BadRequestException(
          `Invalid mobile number format: expected 10 digits, received ${cleanMobile}`,
        );
      }
    }
    const rawAlternateMobile = String(
      proposer['alternateMobileNumber'] || proposer['alternatePhone'] || '',
    ).trim();
    const alternateMobileNumber = rawAlternateMobile.replace(/\D/g, '');
    if (rawAlternateMobile && alternateMobileNumber.length !== 10) {
      throw new BadRequestException(
        `Invalid alternative mobile number format: expected 10 digits, received ${alternateMobileNumber}`,
      );
    }
    if (alternateMobileNumber) {
      proposer['alternateMobileNumber'] = alternateMobileNumber;
    }
    if (proposer['emailId'] || proposer['email']) {
      const email = String(proposer['emailId'] || proposer['email']).trim();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        throw new BadRequestException(`Invalid email format: ${email}`);
      }
    }
    if (proposer['panNumber']) {
      const pan = String(proposer['panNumber']).trim().toUpperCase();
      const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
      if (!panRegex.test(pan)) {
        throw new BadRequestException(
          `Invalid PAN format: expected 10 characters (e.g. ABCDE1234F), received ${pan}`,
        );
      }
    }
    // REQ-4: Address and PIN code validation whenever customer details are provided
    if (proposer['address'] || proposer['communicationAddress']) {
      const addr = String(proposer['address'] || proposer['communicationAddress']).trim();
      if (addr.length < 5) {
        throw new BadRequestException(
          'Customer address must be at least 5 characters in length',
        );
      }
    }
    if (proposer['pincode'] || proposer['pinCode']) {
      const pin = String(proposer['pincode'] || proposer['pinCode']).trim();
      if (!/^[1-9][0-9]{5}$/.test(pin)) {
        throw new BadRequestException(
          `Invalid PIN code format: expected a valid 6-digit Indian postal code, received '${pin}'`,
        );
      }
    }
    // MOTOR-0041: Relationship Manager derived from authenticated user / assignment if missing
    if (!proposer['relationshipManager']) {
      proposer['relationshipManager'] = (user as any).name || (user as any).email || 'Authenticated User';
    }

    if (!contactId && proposer['mobileNumber']) {
      const existingByPhone = await this.prisma.contact.findFirst({
        where: {
          phone: String(proposer['mobileNumber']).trim(),
          companyId,
          deletedAt: null,
        },
        select: { id: true, firstName: true, lastName: true },
      });
      if (existingByPhone) {
        const rawProposerName = String(proposer['customerName'] || '').trim();
        const existingName = `${existingByPhone.firstName || ''} ${existingByPhone.lastName || ''}`.trim();
        if (
          !rawProposerName ||
          !existingName ||
          this.isNameCompatible(existingByPhone.firstName, existingByPhone.lastName, rawProposerName)
        ) {
          contactId = existingByPhone.id;
        }
      }
    }

    if (!contactId && proposer['emailId']) {
      const existingByEmail = await this.prisma.contact.findFirst({
        where: {
          email: String(proposer['emailId']).trim(),
          companyId,
          deletedAt: null,
        },
        select: { id: true, firstName: true, lastName: true },
      });
      if (existingByEmail) {
        const rawProposerName = String(proposer['customerName'] || '').trim();
        const existingName = `${existingByEmail.firstName || ''} ${existingByEmail.lastName || ''}`.trim();
        if (
          !rawProposerName ||
          !existingName ||
          this.isNameCompatible(existingByEmail.firstName, existingByEmail.lastName, rawProposerName)
        ) {
          contactId = existingByEmail.id;
        }
      }
    }

    // ── 3. Agent Assignment (MOTOR-REG-01, MOTOR-REG-02, Phase 26) ──
    let assignedAgentId: string | null = null;
    let assignedExternalCodeId: string | null = null;
    let manualAgentSnapshot: any = null;

    const hasExternalAgentCode = Boolean(dto.externalAgentCode?.trim());
    const hasAgentCodeSystem = Boolean(dto.agentCodeSystem?.trim());
    if (hasExternalAgentCode !== hasAgentCodeSystem) {
      throw new BadRequestException('agentCodeSystem is required with externalAgentCode');
    }

    if (dto.manualAgent?.isManual) {
      if (dto.agentId || hasExternalAgentCode) {
        throw new BadRequestException('Manual Agent details cannot be combined with a registered Agent');
      }
      // Phase 26 & MOTOR-REG-02: Strict validation for manual agent
      const name = (
        dto.manualAgent.manualAgentName ||
        (dto.manualAgent as any).name
      )?.trim();
      const code = (
        dto.manualAgent.manualAgentCode ||
        (dto.manualAgent as any).code ||
        'MANUAL-AGENT'
      )?.trim();
      const contact = (
        dto.manualAgent.manualAgentContact ||
        (dto.manualAgent as any).contact
      )?.trim();
      const rawSource = (
        dto.manualAgent.manualAgentSource ||
        (dto.manualAgent as any).source ||
        'DIRECT'
      )
        .trim()
        .toUpperCase();

      if (!name || name.length < 2 || name.length > 100) {
        throw new BadRequestException(
          'Manual agent requires manualAgentName (2-100 characters)',
        );
      }
      if (!code || code.length < 2 || code.length > 30) {
        throw new BadRequestException(
          'Manual agent requires manualAgentCode (2-30 characters)',
        );
      }
      if (!contact || contact.length < 5 || contact.length > 100) {
        throw new BadRequestException(
          'Manual agent requires valid manualAgentContact (5-100 characters)',
        );
      }
      if (!['DIRECT', 'BROKER', 'REFERRAL'].includes(rawSource)) {
        throw new BadRequestException(
          'Manual agent requires manualAgentSource to be DIRECT, BROKER, or REFERRAL',
        );
      }

      assignedAgentId = null;
      manualAgentSnapshot = {
        isManual: true,
        name,
        code,
        contact,
        source: rawSource,
        manualAgentName: name,
        manualAgentCode: code,
        manualAgentContact: contact,
        manualAgentSource: rawSource,
      };
    } else if (dto.agentId || hasExternalAgentCode) {
      const resolvedCode = hasExternalAgentCode
        ? await this.agentIdentityResolver.resolveExternalCodeForAssignment(
            dto.externalAgentCode!,
            dto.agentCodeSystem!,
            user,
          )
        : null;
      if (dto.agentId && resolvedCode && dto.agentId !== resolvedCode.agentId) {
        throw new BadRequestException('Agent ID does not match the supplied client Agent code');
      }
      const requestedAgentId = dto.agentId || resolvedCode?.agentId;
      // Phase 1.2 & MOTOR-REG-01: Validates tenant match and active status
      const agent = await this.tenantAuthService.assertAssignableAgent(
        requestedAgentId!,
        user,
      );
      const canonical = await this.agentIdentityResolver.validateAgentOwnership(
        agent.id,
        companyId,
      );
      assignedAgentId = canonical.id;
      assignedExternalCodeId = resolvedCode?.externalCodeId || null;
    }
    // Do NOT silently overwrite with lead.agentId!

    // ── 2c. Server-side enforcement of agent contact-collection preference ──
    // The server — not the browser — is the source of truth for this rule.
    // A client cannot bypass enforcement by omitting or spoofing collectContacts.
    {
      let enforceContactCollection = false;

      if (assignedAgentId) {
        // Registered agent: read preference from database
        const agentUser = this.prisma?.user?.findFirst
          ? await this.prisma.user.findFirst({
              where: { agentProfile: { id: assignedAgentId } },
              select: { collectContacts: true },
            })
          : null;
        enforceContactCollection = agentUser?.collectContacts ?? false;
      } else if (!dto.manualAgent?.isManual) {
        // No agent assigned yet: use logged-in actor's preference
        const actorUser = this.prisma?.user?.findUnique
          ? await this.prisma.user.findUnique({
              where: { id: user.id },
              select: { collectContacts: true },
            })
          : null;
        enforceContactCollection = actorUser?.collectContacts ?? false;
      }
      // Manual agent -> OFF (no authoritative user record to read from)

      if (enforceContactCollection) {
        let hasValidName = Boolean(String(proposer['customerName'] || '').trim());
        let hasValidMobile = String(proposer['mobileNumber'] || '').replace(/\D/g, '').trim().length === 10;

        // If a contact is already linked (e.g. from lead or client), check if its records satisfy the requirements
        if (contactId && (!hasValidName || !hasValidMobile)) {
          const linkedContact = await this.prisma.contact.findFirst({
            where: { id: contactId, companyId, deletedAt: null },
            select: { firstName: true, lastName: true, phone: true },
          });
          if (linkedContact) {
            if (!hasValidName && (linkedContact.firstName || linkedContact.lastName)) {
              hasValidName = true;
            }
            if (!hasValidMobile && linkedContact.phone && linkedContact.phone.replace(/\D/g, '').length === 10) {
              hasValidMobile = true;
            }
          }
        }

        const missingFields: string[] = [];
        if (!hasValidName) missingFields.push('customerName');
        if (!hasValidMobile) missingFields.push('mobileNumber (10 digits)');

        if (missingFields.length > 0) {
          throw new BadRequestException({
            statusCode: 400,
            error: 'Bad Request',
            errorCode: 'CONTACT_COLLECTION_REQUIRED',
            message: `The assigned agent requires customer details. Missing or invalid fields: ${missingFields.join(', ')}.`,
            missingFields,
          });
        }
      }
    }

    let customerId = dto.customerId || renewalPolicy?.customerId || undefined;
    const mobileNumber = String(proposer['mobileNumber'] || '').trim();
    const rawName = String(proposer['customerName'] || '').trim();
    const [firstName, ...rest] = (rawName || 'Provisional Customer').split(/\s+/);
    const lastName = rest.join(' ') || (rawName ? '' : 'Customer');
    const emailId = String(proposer['emailId'] || proposer['email'] || '').trim();
    const panNumber = String(proposer['panNumber'] || '').trim().toUpperCase();

    const vehicleDetails = (dto.vehicleDetails || {}) as any;
    let vehicleId: string | null = dto.vehicleId || renewalPolicy?.vehicleId || null;

    // ── 5. Authoritative Pricing via MotorCalculationService ──
    const policyDetails = (dto.policyDetails || {}) as any;
    const saodVerification = (dto.saodVerification || {}) as any;

    const policyTypeMap: Record<
      string,
      'THIRD_PARTY_ONLY' | 'STANDALONE_OD' | 'PACKAGE_COMPREHENSIVE'
    > = {
      TP_ONLY: 'THIRD_PARTY_ONLY',
      SAOD: 'STANDALONE_OD',
      PACKAGE: 'PACKAGE_COMPREHENSIVE',
      THIRD_PARTY_ONLY: 'THIRD_PARTY_ONLY',
      STANDALONE_OD: 'STANDALONE_OD',
      PACKAGE_COMPREHENSIVE: 'PACKAGE_COMPREHENSIVE',
    };

    const isVehicleNew = vehicleDetails.vehicleStatus === 'NEW';
    const policyType = policyTypeMap[dto.policyType] || 'PACKAGE_COMPREHENSIVE';

    // MOTOR-0060 & MOTOR-REG-03: Authoritative server-side SAOD eligibility validation
    if (policyType === 'STANDALONE_OD') {
      const activeTpVerification = {
        activeTpPolicyNumber: saodVerification.tpPolicyNumber || policyDetails.activeTpPolicyNumber,
        activeTpInsurer: saodVerification.tpInsurer || policyDetails.activeTpInsurer,
        activeTpStartDate: saodVerification.tpStartDate || policyDetails.activeTpStartDate,
        activeTpExpiryDate: saodVerification.tpExpiryDate || policyDetails.activeTpExpiryDate,
        activeTpVerificationMethod: saodVerification.verificationMethod || policyDetails.activeTpVerificationMethod,
        activeTpVerificationStatus: saodVerification.verificationStatus || policyDetails.activeTpVerificationStatus,
        activeTpVerifiedByUserConfirmed:
          saodVerification.verifiedByUserConfirmed === true ||
          policyDetails.activeTpVerifiedByUserConfirmed === true,
      };

      if (
        !activeTpVerification.activeTpVerificationMethod ||
        activeTpVerification.activeTpVerificationStatus !== 'VERIFIED' ||
        activeTpVerification.activeTpVerifiedByUserConfirmed !== true
      ) {
        throw new BadRequestException({
          statusCode: 400,
          error: 'Bad Request',
          errorCode: 'ACTIVE_TP_VERIFICATION_REQUIRED',
          message: 'SAOD quotation creation requires verified and explicitly confirmed active TP details.',
        });
      }

      this.motorRuleEngineService.validateSaodEligibility({
        vehicleStatus: isVehicleNew ? 'NEW' : 'EXISTING',
        activeTpPolicyNumber: activeTpVerification.activeTpPolicyNumber,
        activeTpInsurer: activeTpVerification.activeTpInsurer,
        activeTpExpiryDate: activeTpVerification.activeTpExpiryDate,
      });
    }

    const prevPolicy = dto.previousPolicyDetails || {};
    // Renewal quotations can be generated and shared in advance (even when >45 days remain).
    // Note: The 45-day window restriction applies at policy renewal issuance (renew-policy.service.ts).
    const claimInExpiring =
      String(policyDetails.claimInExpiringPolicy || prevPolicy.claimInPreviousYear || '').toLowerCase() === 'yes' ||
      Boolean(prevPolicy.claimInPreviousYear);

    // ── 5. Authoritative Underwriting Rules & NCB Evaluation ──
    const declaredNcb = isVehicleNew ? 0 : Number(dto.ncbPercentage ?? policyDetails.ncbPercentage ?? 0);
    const validSlabs = [0, 20, 25, 35, 45, 50];
    if (!validSlabs.includes(declaredNcb)) {
      throw new BadRequestException(
        `INVALID_NCB_PERCENTAGE: NCB must be one of ${validSlabs.join(', ')}%, received ${declaredNcb}%`,
      );
    }

    const isOldCustomer = Boolean(
      dto.isOldCustomer ?? (dto.proposerDetails as any)?.isOldCustomer,
    );

    const ruleResult = this.motorRuleEngineService.evaluateQuotation({
      vehicleStatus: isVehicleNew ? 'NEW' : 'EXISTING',
      newPolicyType: dto.policyType as any,
      previousPolicyType: prevPolicy.policyType,
      policyExpiryDate: prevPolicy.policyExpiryDate ? new Date(prevPolicy.policyExpiryDate) : null,
      claimInPreviousYear: claimInExpiring,
      ownershipTransfer: Boolean(policyDetails.ownershipTransfer || prevPolicy.ownershipTransfer),
      previousPolicyTransferred: Boolean(policyDetails.previousPolicyTransferred || prevPolicy.previousPolicyTransferred),
      eligibleNcbPercentage: declaredNcb,
      tpExpiryDate: saodVerification.tpExpiryDate ? new Date(saodVerification.tpExpiryDate) : null,
      odExpiryDate: saodVerification.odExpiryDate ? new Date(saodVerification.odExpiryDate) : null,
      isOldCustomer,
    });

    const authoritativeNcb = ruleResult.ncb;

    // SAOD manual overrides must come only from explicit override properties.
    // Legacy display fields also contain calculated values and must not freeze stale totals.
    const parseOptionalAmount = (...values: unknown[]): number | undefined => {
      for (const value of values) {
        if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) {
          return Number(value);
        }
      }
      return undefined;
    };
    const saodOverrides = policyType === 'STANDALONE_OD'
      ? {
          odPremium: parseOptionalAmount(policyDetails.odPremiumAmount, policyDetails.odBasePremiumOverride),
          ncbDiscount: parseOptionalAmount(policyDetails.ncbDiscountOverride),
          addonPremium: parseOptionalAmount(policyDetails.addonPremiumOverride),
          netOdPremium: parseOptionalAmount(policyDetails.netOdPremiumOverride),
          gstAmount: parseOptionalAmount(policyDetails.gstAmountOverride),
          totalPremiumOverride: parseOptionalAmount(policyDetails.totalPremiumOverride),
        }
      : undefined;

    // Resolve TP tenure from a structured value or legacy display label.
    // Never Number() a label: Number("5-Year Long Term TP...") is NaN and
    // previously silently fell back to one year.
    const rawTpTenure = policyDetails.tpTenureYears ?? policyDetails.policyTenure ?? policyDetails.tenure;
    let selectedTpTenure: number | undefined;
    if (rawTpTenure !== undefined && rawTpTenure !== null && rawTpTenure !== '') {
      if (typeof rawTpTenure === 'number' || /^\d+$/.test(String(rawTpTenure).trim())) selectedTpTenure = Number(rawTpTenure);
      else {
        const match = String(rawTpTenure).match(/\b(1|3|5)\s*[- ]?Year/i);
        if (match) selectedTpTenure = Number(match[1]);
      }
      if (!Number.isInteger(selectedTpTenure) || selectedTpTenure! < 1) throw new BadRequestException('Selected TP policy tenure is invalid. Choose a supported numeric tenure.');
    }
    const defaultTpTenure = isVehicleNew ? (dto.vehicleCategory === VehicleCategory.BIKE ? 5 : dto.vehicleCategory === VehicleCategory.PRIVATE_CAR ? 3 : 1) : 1;
    const tpTenureYears = selectedTpTenure ?? defaultTpTenure;

    // ── 6. Authoritative Pricing via MotorCalculationService ──
    const calculationInput: any = {
      vehicleCategory: dto.vehicleCategory,
      vehicleSubType: vehicleDetails.vehicleSubType || vehicleDetails.vehicleType,
      vehicleStatus: isVehicleNew ? 'NEW' : 'EXISTING',
      policyType,
      odTenureYears: 1,
      tpTenureYears,
      policyTenure: tpTenureYears,
      idv: dto.idv || Number(policyDetails.insuredDeclaredValue || 0) || undefined,
      ncbPercent: authoritativeNcb,
      claimInExpiringPolicy: claimInExpiring,
      paCover: policyDetails.paCoverOwner !== false,
      paidDriverLiability:
        String(policyDetails.legalLiabilityPaidDriver || '').toLowerCase() === 'yes',
      addons: Array.isArray(policyDetails.addonsSelected)
        ? policyDetails.addonsSelected
            .map((addon: any) => {
              const code = typeof addon === 'string' ? addon : addon.addonCode || addon.code;
              return {
                addonCode: code,
                ...(typeof addon === 'object' && addon.manualPrice !== undefined
                  ? { manualPrice: Number(addon.manualPrice) }
                  : {}),
                ...(typeof addon === 'object' && addon.amount !== undefined
                  ? { amount: Number(addon.amount) }
                  : (policyDetails.addonPrices && policyDetails.addonPrices[code] !== undefined
                      ? { amount: Number(policyDetails.addonPrices[code]) }
                      : {})),
                ...(typeof addon === 'object' && addon.discountPercent !== undefined
                  ? { discountPercent: Number(addon.discountPercent) }
                  : (policyDetails.addonDiscounts && policyDetails.addonDiscounts[code] !== undefined
                      ? { discountPercent: Number(policyDetails.addonDiscounts[code]) }
                      : {})),
                ...(typeof addon === 'object' && addon.gstRate !== undefined
                  ? { gstRate: Number(addon.gstRate) }
                  : (policyDetails.addonGstRates && policyDetails.addonGstRates[code] !== undefined
                      ? { gstRate: Number(policyDetails.addonGstRates[code]) }
                      : {})),
              };
            })
            .filter((addon: any) => addon.addonCode)
        : [],
      activeTpPolicyNumber: saodVerification.tpPolicyNumber || policyDetails.activeTpPolicyNumber || undefined,
      activeTpExpiryDate: saodVerification.tpExpiryDate || undefined,
      activeTpInsurer: saodVerification.tpInsurer || policyDetails.activeTpInsurer || undefined,
      activeTpStartDate: saodVerification.tpStartDate || policyDetails.activeTpStartDate || undefined,
      activeTpVerificationMethod: saodVerification.verificationMethod || policyDetails.activeTpVerificationMethod || undefined,
      activeTpVerificationStatus: saodVerification.verificationStatus || policyDetails.activeTpVerificationStatus || undefined,
      activeTpVerifiedByUserConfirmed:
        saodVerification.verifiedByUserConfirmed === true ||
        policyDetails.activeTpVerifiedByUserConfirmed === true,
      odDiscountPercent: policyDetails.odDiscountPercent !== undefined && policyDetails.odDiscountPercent !== ''
        ? Number(policyDetails.odDiscountPercent)
        : undefined,
      commercialDiscountPercent: policyDetails.commercialDiscountPercent !== undefined && policyDetails.commercialDiscountPercent !== ''
        ? Number(policyDetails.commercialDiscountPercent)
        : undefined,
      commercialAdjustment: (policyDetails as any).commercialAdjustment !== undefined && (policyDetails as any).commercialAdjustment !== '' && !isNaN(Number((policyDetails as any).commercialAdjustment))
        ? Number((policyDetails as any).commercialAdjustment)
        : (policyDetails.commercialAdjustmentAmount !== undefined && policyDetails.commercialAdjustmentAmount !== '' && !isNaN(Number(policyDetails.commercialAdjustmentAmount))
            ? Number(policyDetails.commercialAdjustmentAmount)
            : undefined),
      commercialAdjustmentAmount: policyDetails.commercialAdjustmentAmount !== undefined && policyDetails.commercialAdjustmentAmount !== '' && !isNaN(Number(policyDetails.commercialAdjustmentAmount))
        ? Number(policyDetails.commercialAdjustmentAmount)
        : ((policyDetails as any).commercialAdjustment !== undefined && (policyDetails as any).commercialAdjustment !== '' && !isNaN(Number((policyDetails as any).commercialAdjustment))
            ? Number((policyDetails as any).commercialAdjustment)
            : undefined),
      commercialAdjustmentDirection: (policyDetails as any).commercialAdjustmentDirection || (policyDetails as any).commercialAdjustmentType || 'SUBTRACT',
      tpDiscountPercent: policyDetails.tpDiscountPercent !== undefined && policyDetails.tpDiscountPercent !== ''
        ? Number(policyDetails.tpDiscountPercent)
        : 0,
      paDiscountPercent: policyDetails.paDiscountPercent !== undefined && policyDetails.paDiscountPercent !== ''
        ? Number(policyDetails.paDiscountPercent)
        : 0,
      discountPercent: policyDetails.discountPercent !== undefined && policyDetails.discountPercent !== ''
        ? Number(policyDetails.discountPercent)
        : (policyDetails.commercialDiscountPercent !== undefined && policyDetails.commercialDiscountPercent !== ''
            ? Number(policyDetails.commercialDiscountPercent)
            : (policyDetails.odDiscountPercent !== undefined && policyDetails.odDiscountPercent !== ''
                ? Number(policyDetails.odDiscountPercent)
                : 0)),
      discountReason: policyDetails.discountReason || undefined,
      previousPolicyExpiryDate: prevPolicy.policyExpiryDate || undefined,
      policyStartDate: policyDetails.policyStartDate || undefined,
      gstRate: policyDetails.gstRate !== undefined && policyDetails.gstRate !== null && policyDetails.gstRate !== ''
        ? Number(policyDetails.gstRate)
        : undefined,
      odPremium: policyType === 'STANDALONE_OD'
        ? saodOverrides?.odPremium
        : ((policyDetails as any).odPremium !== undefined && (policyDetails as any).odPremium !== '' && !isNaN(Number((policyDetails as any).odPremium))
            ? Number((policyDetails as any).odPremium)
            : (policyDetails.odPremiumAmount !== undefined && policyDetails.odPremiumAmount !== '' && !isNaN(Number(policyDetails.odPremiumAmount))
                ? Number(policyDetails.odPremiumAmount)
                : undefined)),
      odPremiumAmount: policyType === 'STANDALONE_OD'
        ? saodOverrides?.odPremium
        : (policyDetails.odPremiumAmount !== undefined && policyDetails.odPremiumAmount !== '' && !isNaN(Number(policyDetails.odPremiumAmount))
            ? Number(policyDetails.odPremiumAmount)
            : ((policyDetails as any).odPremium !== undefined && (policyDetails as any).odPremium !== '' && !isNaN(Number((policyDetails as any).odPremium))
                ? Number((policyDetails as any).odPremium)
                : undefined)),
      editedOdRate: undefined,
      annualTpPremium: policyDetails.editedTpAnnualPremium !== undefined && policyDetails.editedTpAnnualPremium !== '' && !isNaN(Number(policyDetails.editedTpAnnualPremium))
        ? Number(policyDetails.editedTpAnnualPremium)
        : (policyDetails.editedTpPremium !== undefined && policyDetails.editedTpPremium !== '' && !isNaN(Number(policyDetails.editedTpPremium))
            ? Number(policyDetails.editedTpPremium)
            : undefined),
      editedTpAnnualPremium: policyDetails.editedTpAnnualPremium !== undefined && policyDetails.editedTpAnnualPremium !== '' && !isNaN(Number(policyDetails.editedTpAnnualPremium))
        ? Number(policyDetails.editedTpAnnualPremium)
        : (policyDetails.editedTpPremium !== undefined && policyDetails.editedTpPremium !== '' && !isNaN(Number(policyDetails.editedTpPremium))
            ? Number(policyDetails.editedTpPremium)
            : undefined),
      editedTpPremium: policyDetails.editedTpPremium !== undefined && policyDetails.editedTpPremium !== '' && !isNaN(Number(policyDetails.editedTpPremium))
        ? Number(policyDetails.editedTpPremium)
        : undefined,
      editedPaPremium: policyDetails.editedPaPremium !== undefined && policyDetails.editedPaPremium !== '' && !isNaN(Number(policyDetails.editedPaPremium))
        ? Number(policyDetails.editedPaPremium)
        : undefined,
      odGstRate: policyDetails.odGstRate !== undefined && policyDetails.odGstRate !== '' && !isNaN(Number(policyDetails.odGstRate))
        ? Number(policyDetails.odGstRate)
        : undefined,
      tpGstRate: policyDetails.tpGstRate !== undefined && policyDetails.tpGstRate !== '' && !isNaN(Number(policyDetails.tpGstRate))
        ? Number(policyDetails.tpGstRate)
        : undefined,
      paGstRate: policyDetails.paGstRate !== undefined && policyDetails.paGstRate !== '' && !isNaN(Number(policyDetails.paGstRate))
        ? Number(policyDetails.paGstRate)
        : undefined,
      odBasePremium: policyType === 'STANDALONE_OD'
        ? saodOverrides?.odPremium
        : ((policyDetails as any).odBasePremium !== undefined && (policyDetails as any).odBasePremium !== '' && !isNaN(Number((policyDetails as any).odBasePremium))
            ? Number((policyDetails as any).odBasePremium)
            : ((policyDetails as any).odPremium !== undefined && (policyDetails as any).odPremium !== '' && !isNaN(Number((policyDetails as any).odPremium))
                ? Number((policyDetails as any).odPremium)
                : undefined)),
      ncbDiscount: policyType === 'STANDALONE_OD'
        ? saodOverrides?.ncbDiscount
        : ((policyDetails as any).ncbDiscountOverride !== undefined && (policyDetails as any).ncbDiscountOverride !== '' && !isNaN(Number((policyDetails as any).ncbDiscountOverride))
            ? Number((policyDetails as any).ncbDiscountOverride)
            : ((policyDetails as any).ncbDiscount !== undefined && (policyDetails as any).ncbDiscount !== '' && !isNaN(Number((policyDetails as any).ncbDiscount))
                ? Number((policyDetails as any).ncbDiscount)
                : ((policyDetails as any).ncbDiscountAmount !== undefined && (policyDetails as any).ncbDiscountAmount !== '' && !isNaN(Number((policyDetails as any).ncbDiscountAmount))
                    ? Number((policyDetails as any).ncbDiscountAmount)
                    : undefined))),
      addonPremium: policyType === 'STANDALONE_OD'
        ? saodOverrides?.addonPremium
        : ((policyDetails as any).addonPremiumOverride !== undefined && (policyDetails as any).addonPremiumOverride !== '' && !isNaN(Number((policyDetails as any).addonPremiumOverride))
            ? Number((policyDetails as any).addonPremiumOverride)
            : ((policyDetails as any).addonPremium !== undefined && (policyDetails as any).addonPremium !== '' && !isNaN(Number((policyDetails as any).addonPremium))
                ? Number((policyDetails as any).addonPremium)
                : ((policyDetails as any).addOnsPremium !== undefined && (policyDetails as any).addOnsPremium !== '' && !isNaN(Number((policyDetails as any).addOnsPremium))
                    ? Number((policyDetails as any).addOnsPremium)
                    : undefined))),
      netOdPremium: policyType === 'STANDALONE_OD'
        ? saodOverrides?.netOdPremium
        : ((policyDetails as any).netOdPremiumOverride !== undefined && (policyDetails as any).netOdPremiumOverride !== '' && !isNaN(Number((policyDetails as any).netOdPremiumOverride))
            ? Number((policyDetails as any).netOdPremiumOverride)
            : ((policyDetails as any).netOdPremium !== undefined && (policyDetails as any).netOdPremium !== '' && !isNaN(Number((policyDetails as any).netOdPremium))
                ? Number((policyDetails as any).netOdPremium)
                : ((policyDetails as any).odPremiumNet !== undefined && (policyDetails as any).odPremiumNet !== '' && !isNaN(Number((policyDetails as any).odPremiumNet))
                    ? Number((policyDetails as any).odPremiumNet)
                    : undefined))),
      gstAmount: policyType === 'STANDALONE_OD'
        ? saodOverrides?.gstAmount
        : ((policyDetails as any).gstAmountOverride !== undefined && (policyDetails as any).gstAmountOverride !== '' && !isNaN(Number((policyDetails as any).gstAmountOverride))
            ? Number((policyDetails as any).gstAmountOverride)
            : ((policyDetails as any).gstAmount !== undefined && (policyDetails as any).gstAmount !== '' && !isNaN(Number((policyDetails as any).gstAmount))
                ? Number((policyDetails as any).gstAmount)
                : ((policyDetails as any).odGstAmount !== undefined && (policyDetails as any).odGstAmount !== '' && !isNaN(Number((policyDetails as any).odGstAmount))
                    ? Number((policyDetails as any).odGstAmount)
                    : undefined))),
      totalPremiumOverride: policyType === 'STANDALONE_OD'
        ? saodOverrides?.totalPremiumOverride
        : ((policyDetails as any).totalPremiumOverride !== undefined && (policyDetails as any).totalPremiumOverride !== '' && !isNaN(Number((policyDetails as any).totalPremiumOverride))
            ? Number((policyDetails as any).totalPremiumOverride)
            : ((policyDetails as any).totalPremium !== undefined && (policyDetails as any).totalPremium !== '' && !isNaN(Number((policyDetails as any).totalPremium))
                ? Number((policyDetails as any).totalPremium)
                : ((policyDetails as any).totalPremiumInclGST !== undefined && (policyDetails as any).totalPremiumInclGST !== '' && !isNaN(Number((policyDetails as any).totalPremiumInclGST))
                    ? Number((policyDetails as any).totalPremiumInclGST)
                    : ((policyDetails as any).finalPayableAmount !== undefined && (policyDetails as any).finalPayableAmount !== '' && !isNaN(Number((policyDetails as any).finalPayableAmount))
                        ? Number((policyDetails as any).finalPayableAmount)
                        : undefined)))),
      overrides: Array.isArray((policyDetails as any).overrides)
        ? (policyDetails as any).overrides
        : (Array.isArray((dto as any).overrides) ? (dto as any).overrides : undefined),
    };

    const calcResult = await this.motorCalculationService.calculate(calculationInput);

    const odCommissionPercent = Number(
      policyDetails.odCommissionPercent ?? 0,
    );
    const tpCommissionPercent = Number(
      policyDetails.tpCommissionPercent ?? 0,
    );

    const motorMetadata = {
      vehicleCategory: dto.vehicleCategory,
      policyType: dto.policyType,
      registrationNumber: dto.registrationNumber,
      isOldCustomer,
      proposerDetails: dto.proposerDetails,
      vehicleDetails: dto.vehicleDetails,
      policyDetails: dto.policyDetails,
      saodVerification: dto.saodVerification,
      previousPolicyDetails: dto.previousPolicyDetails,
      discounts: {
        odDiscountPercent: calcResult.outputs.discounts?.od?.percent ?? 0,
        odDiscountAmount: calcResult.outputs.odDiscountAmount ?? 0,
        tpDiscountPercent: calcResult.outputs.discounts?.tp?.percent ?? 0,
        tpDiscountAmount: calcResult.outputs.tpDiscountAmount ?? 0,
        paDiscountPercent: calcResult.outputs.discounts?.pa?.percent ?? 0,
        paDiscountAmount: calcResult.outputs.paDiscountAmount ?? 0,
        addonDiscountAmount: calcResult.outputs.payableSummary?.addonDiscountAmount ?? 0,
        commercialDiscountPercent: calcResult.outputs.discounts?.commercial?.percent ?? 0,
        commercialDiscountAmount: calcResult.outputs.commercialDiscountAmount ?? 0,
        commercialAdjustmentAmount: calcResult.outputs.payableSummary?.commercialAdjustmentAmount ?? calcResult.outputs.commercialDiscountAmount ?? 0,
        commercialAdjustmentDirection: calcResult.outputs.payableSummary?.commercialAdjustmentDirection ?? 'SUBTRACT',
        totalDiscountAmount: calcResult.outputs.totalDiscountAmount ?? 0,
      },
      commissions: {
        odCommissionPercent,
        tpCommissionPercent,
      },
      manualAgent: manualAgentSnapshot,
      ruleResult,
      documents: dto.documents,
      workflowStatus: 'READY_FOR_PROPOSAL',
      capturedBy: user.id,
      capturedAt: new Date().toISOString(),
    };

    // ── 7. Atomic Contact, Vehicle, Case, Quotation & Journey Binding ──
    let quotation;
    try {
      quotation = await this.prisma.$transaction(async (tx) => {
        if (this.crmIdentityService) {
          const identityResult = await this.crmIdentityService.ensureLinkedContactAndCustomer(
            tx,
            {
              companyId,
              contactId: contactId || undefined,
              customerId: customerId || undefined,
              phone: mobileNumber || undefined,
              alternatePhone: alternateMobileNumber || undefined,
              email: emailId || undefined,
              firstName: firstName || 'Provisional',
              lastName: lastName,
              panNumber: panNumber || undefined,
              addressLine1: String(proposer['address'] || proposer['communicationAddress'] || '').trim() || undefined,
              pincode: String(proposer['pincode'] || proposer['pinCode'] || '').trim() || undefined,
              createdById: user.id,
              primaryAgentId: assignedAgentId || undefined,
              primaryAgentExternalCodeId: assignedExternalCodeId || undefined,
              createCustomerIfMissing: true,
            },
          );
          contactId = identityResult.contact.id;
          customerId = identityResult.customer?.id;
        } else if (!contactId) {
          const newContact = await this.contactsService.create(
            {
              firstName: firstName || 'Provisional',
              lastName: lastName,
              email: emailId || undefined,
              phone: mobileNumber || undefined,
              alternatePhone: alternateMobileNumber || undefined,
              panNumber: panNumber || undefined,
              type: 'INDIVIDUAL',
            },
            user.id,
          );
          contactId = newContact.id;
        }

        if (!contactId) {
          throw new BadRequestException('Contact could not be resolved or created for this quotation');
        }

        if (assignedAgentId && contactId) {
          const contactAssignment = await tx.contact.findFirst({
            where: { id: contactId, companyId, deletedAt: null },
            select: { assignedAgentId: true, assignedExternalCodeId: true },
          });
          if (!assignedExternalCodeId && contactAssignment?.assignedAgentId === assignedAgentId) {
            assignedExternalCodeId = contactAssignment.assignedExternalCodeId;
          }
        }

        if (!vehicleId && contactId) {
          const vehicleCategoryEnum = dto.vehicleCategory as VehicleCategory;
          const upserted = await this.vehicleDataService.upsertVehicle(
            {
              contactId,
              customerId,
              category: vehicleCategoryEnum,
              registrationNumber: dto.registrationNumber,
              makeModel: vehicleDetails.makeModel,
              fuelType: vehicleDetails.fuelType,
              manufactureYearMonth: vehicleDetails.manufactureYearMonth,
              dateOfRegistration: vehicleDetails.dateOfRegistration,
              engineNumber: vehicleDetails.engineNumber,
              chassisNumber: vehicleDetails.chassisNumber,
              rtoLocation: vehicleDetails.rtoLocation,
              categorySpecificData: vehicleDetails.categorySpecificData,
            },
            user.id,
            companyId,
            tx,
          );
          vehicleId = upserted.id;
        }

        // Ensure canonical parent MotorQuotationCase exists (MOTOR-0013: Prevent orphan quotations)
        if (!activeCaseId) {
          const generatedCaseCode = await this.numberingEngine.generateNext('MOTOR_CASE', tx);
          const autoCase = await tx.motorQuotationCase.create({
            data: {
              companyId,
              caseCode: generatedCaseCode,
              category: dto.vehicleCategory as any,
              vehicleStatus: isVehicleNew ? 'NEW' : 'EXISTING',
              registrationNumber: dto.registrationNumber || null,
              contactId: contactId as string,
              vehicleId,
              leadId: dto.leadId || null,
              journeyId: journey?.id || null,
              customerSnapshot: proposer as any,
              vehicleSnapshot: vehicleDetails as any,
              previousPolicySnapshot: prevPolicy ? (prevPolicy as any) : undefined,
              status: 'QUOTED',
            },
          });
          activeCaseId = autoCase.id;
        } else if (existingCase && existingCase.status === 'OPEN') {
          await tx.motorQuotationCase.update({
            where: { id: activeCaseId },
            data: { status: 'QUOTED' },
          });
        }

        // Customer acceptance locks the winning version for this case.
        // Once accepted, no further insurer alternatives may be added.
        if (activeCaseId) {
          const caseQuotes = await tx.quotation.findMany({
            where: {
              companyId,
              caseId: activeCaseId,
              productType: 'MOTOR',
              deletedAt: null,
            },
            select: { id: true, quotationCode: true, motorMetadata: true },
          });
          const acceptedQuote = caseQuotes.find((candidate: any) => {
            const evidence = (candidate.motorMetadata as any)?.customerAcceptance;
            return Boolean(evidence?.evidenceMethod && evidence?.timestamp);
          });
          if (acceptedQuote) {
            throw new ConflictException(
              `This case already has customer-accepted quotation ${acceptedQuote.quotationCode || acceptedQuote.id}. Reopen it through the authorized case workflow before adding another alternative.`,
            );
          }

          // A case represents one customer/vehicle comparison. Do not create the
          // same insurer alternative twice: revisions belong under the explicit
          // quotation-version workflow, not as duplicate insurer rows.
          const existingInsurerAlternative = await tx.quotation.findFirst({
            where: {
              companyId,
              caseId: activeCaseId,
              insurerId: insurer.id,
              productType: 'MOTOR',
              deletedAt: null,
            },
            select: { id: true, quotationCode: true },
          });
          if (existingInsurerAlternative) {
            throw new ConflictException(
              `An alternative for ${insurer.name} already exists in this case (${existingInsurerAlternative.quotationCode || existingInsurerAlternative.id}). Open that quotation to create an explicit revision instead of adding the same insurer again.`,
            );
          }
        }

        const quotationCode = await this.numberingEngine.generateNext('QUOTATION', tx);
        const createdQuotation = await tx.quotation.create({
          data: {
            companyId,
            quotationCode,
            title: `Motor ${dto.vehicleCategory} — ${dto.policyType} | ${dto.registrationNumber || 'New Vehicle'}`,
            productType: 'MOTOR',
            insurerId: insurer.id,
            insurerName: insurer.name,
            sumInsured: dto.idv || 0,
            basePremium: calcResult.outputs.basePremium,
            gstAmount: calcResult.outputs.totalGst,
            totalPremium: calcResult.outputs.totalPremium,
            ncbPercentage: calcResult.inputs.effectiveNcb,
            vehicleCategory: dto.vehicleCategory as any,
            policyType: dto.policyType,
            registrationNumber: dto.registrationNumber || null,
            policyTenure: calcResult.inputs.tpTenure,
            calculationSnapshot: calcResult as any,
            calculationVersion: calcResult.calculationVersion,
            issuanceStatus: 'DRAFT',
            // Backend is SOLE authority for workflowState — derived from rule engine result,
            // NOT from client-supplied status field. Client-driven workflowState is prohibited.
            workflowState: ruleResult.inspectionRequired
              ? 'INSPECTION_REQUIRED'
              : 'READY_FOR_PROPOSAL',
            motorMetadata: motorMetadata as any,
            expiryDate: new Date(Date.now() + 30 * 86400000),
            contactId: contactId as string,
            vehicleId,
            leadId: dto.leadId || null,
            caseId: activeCaseId,
            renewalOfPolicyId: renewalPolicy?.id || null,
            agentId: assignedAgentId,
            agentExternalCodeId: assignedExternalCodeId,
            createdById: user.id,
          },
        });

        // Persist SAOD verification evidence against the quotation so the
        // confirmed verifier, method, timestamps and TP details are auditable.
        if (policyType === 'STANDALONE_OD') {
          await tx.saodTpVerification.create({
            data: {
              quotationId: createdQuotation.id,
              tpInsurer: saodVerification.tpInsurer,
              tpPolicyNumber: saodVerification.tpPolicyNumber,
              tpStartDate: new Date(saodVerification.tpStartDate),
              tpExpiryDate: new Date(saodVerification.tpExpiryDate),
              verificationStatus: 'VERIFIED',
              verificationMethod: saodVerification.verificationMethod,
              evidenceDocumentUrl: saodVerification.evidenceDocumentUrl || null,
              verifierNotes: saodVerification.verifierNotes || null,
              verifiedById: user.id,
              verifiedAt: new Date(),
            },
          });
        }

      // Bind journey 1:1
      if (journey) {
        await tx.motorJourney.update({
          where: { id: journey.id },
          data: {
            quotationId: createdQuotation.id,
            status: 'QUOTED',
          },
        });
      }

      // Create canonical previous policy record if supplied
      if (prevPolicy.policyType && prevPolicy.policyType !== 'NOT_AVAILABLE') {
        const pType = ['COMPREHENSIVE', 'THIRD_PARTY', 'SAOD'].includes(prevPolicy.policyType)
          ? (prevPolicy.policyType as any)
          : null;
        if (pType) {
          await tx.motorPreviousPolicy.create({
            data: {
              quotationId: createdQuotation.id,
              previousPolicyType: pType,
              previousInsurerName: prevPolicy.insurerName || 'Previous Insurer',
              previousPolicyNumber: prevPolicy.policyNumber || 'PREV-NUM',
              policyExpiryDate: prevPolicy.policyExpiryDate ? new Date(prevPolicy.policyExpiryDate) : new Date(),
              claimInPreviousYear: Boolean(prevPolicy.claimInPreviousYear),
              ownershipTransfer: Boolean(prevPolicy.ownershipTransfer),
            },
          });
        }
      }

      if (dto.leadId) {
        await tx.lead
          .update({
            where: { id: dto.leadId },
            data: {
              status: 'QUOTE_PREPARED',
              currentWorkflowStep: 'QUOTATION',
            },
          })
          .catch((err) => {
            console.warn(`Lead update after quote capture:`, err.message);
          });
      }

      return createdQuotation;
    });
    } catch (err: any) {
      require('fs').writeFileSync('capture-error.log', err.stack || err.message || String(err));
      throw err;
    }

    return {
      message: 'Motor insurance quote captured using authoritative backend pricing',
      quotationCode: quotation.quotationCode,
      id: quotation.id,
      caseId: quotation.caseId || null,
      journeyId: journey?.id || null,
      vehicleCategory: quotation.vehicleCategory,
      policyType: quotation.policyType,
      registrationNumber: quotation.registrationNumber,
      totalPremium: Number(quotation.totalPremium),
      idv: Number(quotation.sumInsured),
      ncbPercentage: Number(quotation.ncbPercentage),
      workflowState: quotation.workflowState,
      status: quotation.status,
      authoritativeDates: calcResult.authoritativeDates,
      createdAt: quotation.createdAt,
    };
  }

  private isNameCompatible(
    existingFirst?: string | null,
    existingLast?: string | null,
    incomingFullName?: string | null,
  ): boolean {
    if (!incomingFullName) return true;
    const parts = incomingFullName.trim().split(/\s+/);
    return arePersonNamesCompatible(
      existingFirst,
      existingLast,
      parts[0],
      parts.slice(1).join(' '),
    );
  }
}
