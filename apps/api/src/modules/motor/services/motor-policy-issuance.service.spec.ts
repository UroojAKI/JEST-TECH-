import { Test, TestingModule } from '@nestjs/testing';
import { MotorPolicyIssuanceService } from './motor-policy-issuance.service';
import { PosEligibilityService } from '../../pos-partners/services/pos-eligibility.service';
import { MotorPaymentTrackingService } from './motor-payment-tracking.service';
import { ResourceAuthorizationService } from '../../../common/services/resource-authorization.service';
import { NumberingEngineService } from '../../administration/services/numbering-engine/numbering-engine.service';
import { PrismaService } from '../../../database/prisma.service';
import { RoleType, UserStatus, Prisma } from '@prisma/client';
import {
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { ActorContext } from '../../../common/interfaces/actor-context.interface';

describe('MotorPolicyIssuanceService (Iteration 8)', () => {
  let service: MotorPolicyIssuanceService;
  let prisma: any;
  let paymentService: any;
  let authzService: ResourceAuthorizationService;
  let numberingService: any;
  let posEligibilityService: any;

  beforeEach(async () => {
    authzService = new ResourceAuthorizationService();
    paymentService = {
      canProceedToPolicy: jest.fn(),
    };
    numberingService = {
      generateNext: jest.fn().mockImplementation((entityType: string) => {
        if (entityType === 'POLICY') return Promise.resolve('POL-2026-000001');
        if (entityType === 'VEHICLE') return Promise.resolve('VEH-2026-000001');
        return Promise.resolve('SEQ-000001');
      }),
    };
    posEligibilityService = {
      assertEligibleForIssuance: jest.fn(),
    };
    prisma = {
      quotation: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      policy: {
        create: jest.fn(),
        update: jest.fn().mockResolvedValue({ id: 'pol-1' }),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      policyDocument: {
        create: jest.fn().mockResolvedValue({ id: 'pdoc-1' }),
      },
      policyHistory: {
        create: jest.fn(),
      },
      policyNominee: {
        create: jest.fn(),
      },
      quotationHistory: {
        create: jest.fn(),
      },
      renewalJob: {
        upsert: jest.fn(),
      },
      auditLog: {
        create: jest.fn(),
      },
      outboxEvent: {
        upsert: jest.fn(),
      },
      motorPaymentRecord: {
        findUnique: jest.fn(),
        upsert: jest.fn(),
      },
      renewalTask: {
        upsert: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
      motorInspection: {
        findUnique: jest.fn(),
      },
      vehicle: {
        update: jest.fn(),
        create: jest.fn().mockResolvedValue({ id: 'veh-1' }),
      },
      lead: {
        update: jest.fn(),
      },
      leadStageHistory: {
        create: jest.fn(),
      },
      $transaction: jest.fn((callback) => callback(prisma)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        MotorPolicyIssuanceService,
        { provide: PrismaService, useValue: prisma },
        { provide: MotorPaymentTrackingService, useValue: paymentService },
        { provide: ResourceAuthorizationService, useValue: authzService },
        { provide: NumberingEngineService, useValue: numberingService },
        { provide: PosEligibilityService, useValue: posEligibilityService },
      ],
    }).compile();

    service = module.get<MotorPolicyIssuanceService>(
      MotorPolicyIssuanceService,
    );
  });

  const createActor = (role: RoleType): ActorContext => ({
    userId: 'usr-actor-1',
    email: 'user@jest.com',
    firstName: 'User',
    lastName: 'One',
    organizationId: 'org-1',
    companyId: 'org-1',
    role,
    roles: [role],
    permissions: [],
    workspaces: ['BACK_OFFICE'],
    status: UserStatus.ACTIVE,
  });

  const validDto = {
    actualPolicyNumber: 'POL-HDFC-999888',
    actualPremium: 17638.88,
    startDate: '2026-09-01T00:00:00.000Z',
    endDate: '2027-08-31T23:59:59.000Z',
    documentFileKey: 'docs/test-policy.pdf',
    documentFileName: 'test-policy.pdf',
  };

  const validQuote = {
    id: 'q-100',
    companyId: 'org-1',
    quotationCode: 'QTN-000100',
    contactId: 'c-100',
    totalPremium: 17638.88,
    policy: null,
    workflowState: 'PAYMENT_DONE',
    calculationSnapshot: {
      calculationVersion: '1.0.0',
      rateConfigurationVersion: '1.0.0',
      totalPremium: 17638.88,
      inputs: { policyType: 'PACKAGE_COMPREHENSIVE', tpTenure: 1 },
    },
    motorMetadata: {},
    motorInspection: null,
  };

  describe('issuePolicy', () => {

    it('should reject policy issuance if policy PDF document is missing (REQ-2)', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      paymentService.canProceedToPolicy.mockResolvedValue({ allowed: true });
      prisma.quotation.findUnique.mockResolvedValue({
        ...validQuote,
        paymentRecord: { status: 'PAID', amount: 17638.88, referenceNumber: 'TXN-1' },
        documents: [],
        motorDocuments: [],
      });
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        status: 'PAID',
        amount: 17638.88,
        referenceNumber: 'TXN-1',
      });

      const dtoWithoutPdf = { ...validDto, documentFileKey: undefined };
      await expect(
        service.issuePolicy('q-100', dtoWithoutPdf, opsActor),
      ).rejects.toThrow('Official policy schedule PDF document is mandatory');
    });

    it('should successfully issue policy and schedule renewal when called by OPERATIONS', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      paymentService.canProceedToPolicy.mockResolvedValue({
        allowed: true,
        blockers: [],
      });
      prisma.quotation.findUnique.mockResolvedValue(validQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });
      prisma.policy.create.mockResolvedValue({
        id: 'pol-1',
        policyNumber: 'POL-HDFC-999888',
        status: 'ACTIVE',
      });

      const policy = await service.issuePolicy('q-100', validDto, opsActor);

      expect(policy).toBeDefined();
      expect(prisma.policy.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ distributionChannel: 'DIRECT' }),
        }),
      );
      expect(posEligibilityService.assertEligibleForIssuance).not.toHaveBeenCalled();
      expect(prisma.quotation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            issuanceStatus: 'ISSUED',
            status: 'CONVERTED_TO_POLICY',
          }),
        }),
      );
      // Verify durable renewal scheduled across canonical offsets [45, 30, 15, 7, 0, -1]
      expect(prisma.renewalJob.upsert).toHaveBeenCalledTimes(6);
    });

    it('should issue with an active unmapped Agent POS and keep insurer identifiers null', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      paymentService.canProceedToPolicy.mockResolvedValue({ allowed: true, blockers: [] });
      prisma.quotation.findUnique.mockResolvedValue({
        ...validQuote,
        insurerName: 'HDFC ERGO General Insurance',
      });
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });
      posEligibilityService.assertEligibleForIssuance.mockResolvedValue({
        partner: { id: 'pos-unmapped-1', posCode: 'POS-UNMAPPED-1', name: 'Unmapped POS' },
        mapping: null,
        insurer: null,
      });
      prisma.policy.create.mockResolvedValue({
        id: 'pol-pos-unmapped',
        policyNumber: 'POL-POS-UNMAPPED',
        status: 'ACTIVE',
      });

      await service.issuePolicy('q-100', { ...validDto, posPartnerId: 'pos-unmapped-1' } as any, opsActor);

      expect(posEligibilityService.assertEligibleForIssuance).toHaveBeenCalledWith(expect.objectContaining({
        posPartnerId: 'pos-unmapped-1',
        companyId: 'org-1',
        policyInsurerName: 'HDFC ERGO General Insurance',
      }));
      expect(prisma.policy.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({
          posPartnerId: 'pos-unmapped-1',
          posInsurerMappingId: null,
          distributionChannel: 'POS',
          insurerNameSnapshot: 'HDFC ERGO General Insurance',
          insurerPartnerCodeSnapshot: null,
          insurerPospIdSnapshot: null,
        }),
      }));
    });

    it('allows multiple issued policies to reference the same Agent POS partner', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      let policySequence = 0;
      numberingService.generateNext.mockImplementation((entityType: string) => {
        if (entityType === 'POLICY') return Promise.resolve(`POL-SHARED-POS-${++policySequence}`);
        if (entityType === 'VEHICLE') return Promise.resolve(`VEH-SHARED-POS-${policySequence}`);
        return Promise.resolve(`SEQ-SHARED-POS-${policySequence}`);
      });
      paymentService.canProceedToPolicy.mockResolvedValue({ allowed: true, blockers: [] });
      prisma.quotation.findUnique
        .mockResolvedValueOnce({ ...validQuote, id: 'q-shared-pos-1', vehicleId: 'veh-shared-1', insurerName: 'HDFC ERGO' })
        .mockResolvedValueOnce({ ...validQuote, id: 'q-shared-pos-2', vehicleId: 'veh-shared-2', insurerName: 'HDFC ERGO' });
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        status: 'PAID',
        amount: 17638.88,
      });
      posEligibilityService.assertEligibleForIssuance.mockResolvedValue({
        partner: { id: 'pos-shared', posCode: 'POS-SHARED', name: 'Shared Agent POS' },
        mapping: { id: 'mapping-hdfc', insurerPartnerCode: 'HDFC-PARTNER-01', insurerPospId: 'HDFC-POSP-01' },
        insurer: { id: 'ins-hdfc', code: 'HDFC_ERGO', name: 'HDFC ERGO' },
      });
      prisma.policy.create
        .mockResolvedValueOnce({ id: 'policy-shared-1', policyNumber: 'POL-SHARED-POS-1', status: 'ACTIVE' })
        .mockResolvedValueOnce({ id: 'policy-shared-2', policyNumber: 'POL-SHARED-POS-2', status: 'ACTIVE' });

      await service.issuePolicy('q-shared-pos-1', { ...validDto, posPartnerId: 'pos-shared' } as any, opsActor);
      await service.issuePolicy('q-shared-pos-2', { ...validDto, posPartnerId: 'pos-shared' } as any, opsActor);

      const createdPolicyData = prisma.policy.create.mock.calls.map(([args]: any[]) => args.data);
      expect(createdPolicyData).toHaveLength(2);
      expect(createdPolicyData.map((data: any) => data.posPartnerId)).toEqual(['pos-shared', 'pos-shared']);
      expect(createdPolicyData.map((data: any) => data.posInsurerMappingId)).toEqual(['mapping-hdfc', 'mapping-hdfc']);
    });

    it('should reject policy issuance when attempted by unauthorized role', async () => {
      const viewerActor = createActor(RoleType.AGENT);

      await expect(
        service.issuePolicy('q-100', validDto, viewerActor),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should block policy issuance when payment gate fails', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      prisma.quotation.findUnique.mockResolvedValue(validQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PENDING',
        amount: 0,
      });

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow(ConflictException);
    });

    it('should block policy issuance when an active policy is already running for the vehicle', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      prisma.quotation.findUnique.mockResolvedValue({
        ...validQuote,
        registrationNumber: 'MH02CB1234',
      });
      // Mock finding an existing active policy for the vehicle
      prisma.policy.findFirst.mockResolvedValue({
        id: 'existing-pol',
        policyNumber: 'POL-EXISTING-99',
        expiryDate: new Date('2028-05-15T00:00:00.000Z'),
      });

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow(ConflictException);
    });

    it('should reject policy issuance with invalid date range', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const invalidDateDto = {
        ...validDto,
        startDate: '2027-01-01',
        endDate: '2026-01-01', // End before start!
      };

      await expect(
        service.issuePolicy('q-100', invalidDateDto, opsActor),
      ).rejects.toThrow(BadRequestException);
    });

    it('PHASE 14: should safely reconcile state on crash recovery when policy exists with matching financials', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const recoveredQuote = {
        ...validQuote,
        policy: {
          id: 'pol-recovered-1',
          policyNumber: 'POL-REC-001',
          premiumAmount: 17638.88,
          startDate: new Date('2026-09-26'),
        },
      };
      prisma.quotation.findUnique.mockResolvedValue(recoveredQuote);

      const policy = await service.issuePolicy('q-100', validDto, opsActor);

      expect(policy.id).toBe('pol-recovered-1');
      expect(prisma.policy.create).not.toHaveBeenCalled();
      expect(prisma.quotation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'q-100' },
          data: expect.objectContaining({
            issuanceStatus: 'ISSUED',
            status: 'CONVERTED_TO_POLICY',
          }),
        }),
      );
    });

    it('PHASE 14: should transition quotation to ISSUANCE_MANUAL_REVIEW if existing policy has financial mismatch', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const mismatchedQuote = {
        ...validQuote,
        policy: {
          id: 'pol-mismatch-1',
          policyNumber: 'POL-MIS-001',
          premiumAmount: 9999.00, // Mismatched! Expected: 17638.88
          startDate: new Date('2026-09-26'),
        },
      };
      prisma.quotation.findUnique.mockResolvedValue(mismatchedQuote);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow('CRASH_RECOVERY_MISMATCH');

      expect(prisma.quotation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'q-100' },
          data: expect.objectContaining({
            workflowState: 'ISSUANCE_MANUAL_REVIEW',
          }),
        }),
      );
    });

    it('PHASE 14: should reject when quotation is locked in ISSUANCE_IN_PROGRESS within lock TTL', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const lockedQuote = {
        ...validQuote,
        workflowState: 'ISSUANCE_IN_PROGRESS',
        updatedAt: new Date(Date.now() - 60 * 1000), // Updated 1 min ago (lock active)
      };
      prisma.quotation.findUnique.mockResolvedValue(lockedQuote);
      prisma.policy.findFirst.mockResolvedValue(null);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow('ISSUANCE_IN_PROGRESS');
    });

    it('PAY-003: Maker-Checker: should reject policy issuance when actor is the quotation creator', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const creatorQuote = {
        ...validQuote,
        createdById: opsActor.userId, // Creator attempting to self-issue!
      };
      prisma.quotation.findUnique.mockResolvedValue(creatorQuote);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow(ForbiddenException);
    });

    it('PAY-003: Maker-Checker: should reject policy issuance when actor is the assigned sales agent', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const agentQuote = {
        ...validQuote,
        agentId: opsActor.userId, // Agent attempting to self-issue!
      };
      prisma.quotation.findUnique.mockResolvedValue(agentQuote);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow(ForbiddenException);
    });

    it('PAY-003 Gate 2: should block policy issuance when customer KYC is rejected', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const rejectedKycQuote = {
        ...validQuote,
        contact: { id: 'c-100', panNumber: null },
        account: { id: 'acc-1', kycStatus: 'REJECTED' },
      };
      prisma.quotation.findUnique.mockResolvedValue(rejectedKycQuote);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow('Customer KYC has been rejected');
    });

    it('PAY-003 Gate 2: should allow policy issuance when PAN details are omitted (optional PAN)', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      paymentService.canProceedToPolicy.mockResolvedValue({
        allowed: true,
        blockers: [],
      });
      const optionalPanQuote = {
        ...validQuote,
        contact: { id: 'c-100', panNumber: null }, // No PAN
        account: { id: 'acc-1', kycStatus: 'PENDING' }, // Pending is allowed
      };
      prisma.quotation.findUnique.mockResolvedValue(optionalPanQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });
      prisma.policy.create.mockResolvedValue({
        id: 'pol-1',
        policyNumber: 'POL-HDFC-999888',
        status: 'ACTIVE',
      });

      const policy = await service.issuePolicy('q-100', validDto, opsActor);
      expect(policy).toBeDefined();
    });

    it('PAY-003 Gate 3: should block policy issuance when mandatory inspection is not completed or waived', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const pendingInspQuote = {
        ...validQuote,
        motorInspection: { id: 'insp-1', status: 'REQUIRED' },
      };
      prisma.quotation.findUnique.mockResolvedValue(pendingInspQuote);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow('Mandatory vehicle inspection is in');
    });

    it('PAY-003 Gate 4: should block policy issuance when proposal is not approved', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const unapprovedPropQuote = {
        ...validQuote,
        proposal: { id: 'prop-1', status: 'SUBMITTED' },
      };
      prisma.quotation.findUnique.mockResolvedValue(unapprovedPropQuote);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow('Insurance proposal has not been approved');
    });

    it('PAY-003 Gate 5: should block policy issuance on payment amount mismatch', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      prisma.quotation.findUnique.mockResolvedValue(validQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 15000.00, // Mismatched (expected 17638.88)
      });

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow('must exactly equal authoritative payable premium');
    });

    it('PAY-003 Gate 6: should block policy issuance when mandatory documents are unverified', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const unverifiedDocsQuote = {
        ...validQuote,
        motorDocuments: [
          { id: 'doc-1', documentType: 'RC', verificationStatus: 'VERIFIED' },
          { id: 'doc-2', documentType: 'AADHAAR', verificationStatus: 'PENDING' },
        ],
      };
      prisma.quotation.findUnique.mockResolvedValue(unverifiedDocsQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow('Vehicle & policy documents pending Back Office verification');
    });

    it('should normalize cash payment reference and method during manual issuance to avoid duplicate key collision', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const manualCashQuote = {
        ...validQuote,
        workflowState: 'READY_FOR_PROPOSAL',
      };
      prisma.quotation.findUnique.mockResolvedValue(manualCashQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue(null);
      prisma.motorPaymentRecord.upsert.mockResolvedValue({
        id: 'pay-cash-1',
        quotationId: 'q-100',
        status: 'PAID',
        paymentMethod: 'Cash',
        referenceNumber: 'CASH-QTN-000100',
        amount: 17638.88,
      });
      prisma.policy.create.mockResolvedValue({
        id: 'pol-cash-1',
        policyNumber: 'POL-CASH-001',
        status: 'ACTIVE',
      });

      const cashDto = {
        ...validDto,
        paymentReference: 'cash',
        confirmPaymentReceived: true,
      };

      const result = await service.issuePolicy('q-100', cashDto, opsActor);

      expect(result).toBeDefined();
      expect(prisma.motorPaymentRecord.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            paymentMethod: 'Cash',
            referenceNumber: 'CASH-QTN-000100',
            status: 'PAID',
          }),
        }),
      );
    });

    it('should assign agent User ID to RenewalTask instead of Agent profile ID', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const quoteWithAgent = {
        ...validQuote,
        agentId: 'agent-profile-uuid',
        agent: {
          id: 'agent-profile-uuid',
          userId: 'user-sales-agent-uuid',
        },
      };
      prisma.quotation.findUnique.mockResolvedValue(quoteWithAgent);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });
      prisma.user.findUnique.mockResolvedValue({ id: 'user-sales-agent-uuid' });
      prisma.policy.create.mockResolvedValue({
        id: 'pol-agent-1',
        policyNumber: 'POL-AGENT-001',
        status: 'ACTIVE',
      });

      await service.issuePolicy('q-100', validDto, opsActor);

      expect(prisma.renewalTask.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            agentId: 'user-sales-agent-uuid',
            offsetDays: 30,
            status: 'PENDING',
          }),
        }),
      );
    });

    it('should preemptively reject policy issuance when policyNumber is already in use', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      prisma.quotation.findUnique.mockResolvedValue(validQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });

      // Mock finding an existing policy with the same policy number
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-collision-1',
        policyNumber: 'POL-HDFC-999888',
        actualPolicyNumber: 'POL-HDFC-999888',
        quotationId: 'q-other-999',
      });

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow(ConflictException);

      expect(prisma.policy.create).not.toHaveBeenCalled();
    });

    it('should catch P2002 unique collision cleanly without querying aborted transaction', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      prisma.quotation.findUnique.mockResolvedValue(validQuote);
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });

      // Preemptive check returns null (e.g. concurrent race condition)
      prisma.policy.findFirst.mockResolvedValue(null);

      // tx.policy.create throws Prisma P2002
      const p2002Error = new Prisma.PrismaClientKnownRequestError(
        'Unique constraint failed on the fields: (`policyNumber`)',
        { code: 'P2002', clientVersion: '5.0.0' },
      );
      prisma.policy.create.mockRejectedValueOnce(p2002Error);

      await expect(
        service.issuePolicy('q-100', validDto, opsActor),
      ).rejects.toThrow(ConflictException);
    });

    it('should allow linked renewal issuance even while predecessor policy has future expiry and mark predecessor RENEWED', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const predecessorId = 'pol-predecessor-366';
      const futureExpiry = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
      const renewalStart = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
      const renewalEnd = new Date(renewalStart);
      renewalEnd.setFullYear(renewalEnd.getFullYear() + 1);

      prisma.quotation.findUnique.mockResolvedValue({
        ...validQuote,
        registrationNumber: 'KA30S1568',
        renewalOfPolicyId: predecessorId,
      });
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });
      prisma.policy.findMany = jest.fn().mockImplementation(async (args: any) => {
        // When predecessor is excluded by id: { not: predecessorId }, no conflicting active policy exists
        if (args?.where?.id?.not === predecessorId) {
          return [];
        }
        return [
          {
            id: predecessorId,
            policyNumber: '366003312519024642',
            actualPolicyNumber: '366003312519024642',
            expiryDate: futureExpiry,
          },
        ];
      });
      prisma.policy.findUnique = jest.fn().mockResolvedValue({
        id: predecessorId,
        policyNumber: '366003312519024642',
        status: 'ACTIVE',
      });
      prisma.policy.create.mockResolvedValue({
        id: 'pol-renewal-new',
        policyNumber: 'POL-HDFC-999888',
        status: 'ISSUED',
        renewedFromPolicyId: predecessorId,
      });

      const issued = await service.issuePolicy(
        'q-100',
        {
          ...validDto,
          startDate: renewalStart.toISOString(),
          endDate: renewalEnd.toISOString(),
        },
        opsActor,
      );

      expect(issued.id).toBe('pol-renewal-new');
      expect(prisma.policy.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: { not: predecessorId },
          }),
        }),
      );
      expect(prisma.policy.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: predecessorId },
          data: expect.objectContaining({ status: 'RENEWED' }),
        }),
      );
    });

    it('should allow unlinked non-overlapping renewal within 90-day window and transition predecessor to RENEWED', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const predecessorId = 'pol-expiring-3days';
      const futureExpiry = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
      const renewalStart = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
      const renewalEnd = new Date(renewalStart);
      renewalEnd.setFullYear(renewalEnd.getFullYear() + 1);

      prisma.quotation.findUnique.mockResolvedValue({
        ...validQuote,
        registrationNumber: 'KA30S1568',
        renewalOfPolicyId: null,
      });
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });
      prisma.policy.findMany = jest.fn().mockResolvedValue([
        {
          id: predecessorId,
          policyNumber: '366003312519024642',
          actualPolicyNumber: '366003312519024642',
          expiryDate: futureExpiry,
        },
      ]);
      prisma.policy.findUnique = jest.fn().mockResolvedValue({
        id: predecessorId,
        policyNumber: '366003312519024642',
        status: 'ACTIVE',
      });
      prisma.policy.create.mockResolvedValue({
        id: 'pol-renewal-unlinked',
        policyNumber: 'POL-HDFC-999888',
        status: 'ISSUED',
      });

      const issued = await service.issuePolicy(
        'q-100',
        {
          ...validDto,
          startDate: renewalStart.toISOString(),
          endDate: renewalEnd.toISOString(),
        },
        opsActor,
      );

      expect(issued.id).toBe('pol-renewal-unlinked');
      expect(prisma.policy.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: predecessorId },
          data: expect.objectContaining({ status: 'RENEWED' }),
        }),
      );
    });

    it('should still block duplicate policy issuance when existing policy overlaps start date or exceeds 90-day window', async () => {
      const opsActor = createActor(RoleType.BACK_OFFICE);
      const farFutureExpiry = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);
      const overlappingStart = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000);
      const overlappingEnd = new Date(overlappingStart);
      overlappingEnd.setFullYear(overlappingEnd.getFullYear() + 1);

      prisma.quotation.findUnique.mockResolvedValue({
        ...validQuote,
        registrationNumber: 'KA30S1568',
        renewalOfPolicyId: null,
      });
      prisma.motorPaymentRecord.findUnique.mockResolvedValue({
        quotationId: 'q-100',
        status: 'PAID',
        amount: 17638.88,
      });
      prisma.policy.findMany = jest.fn().mockResolvedValue([
        {
          id: 'pol-running-far',
          policyNumber: '366003312519024642',
          actualPolicyNumber: '366003312519024642',
          expiryDate: farFutureExpiry,
        },
      ]);

      await expect(
        service.issuePolicy(
          'q-100',
          {
            ...validDto,
            startDate: overlappingStart.toISOString(),
            endDate: overlappingEnd.toISOString(),
          },
          opsActor,
        ),
      ).rejects.toThrow('already has an active policy issued');

      expect(prisma.policy.create).not.toHaveBeenCalled();
    });
  });
});
