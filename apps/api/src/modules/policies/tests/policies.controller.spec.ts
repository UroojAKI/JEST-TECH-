import { Test, TestingModule } from '@nestjs/testing';
import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PolicyStatus, RoleType, UserStatus } from '@prisma/client';

import { PoliciesController } from '../controllers/policies.controller';
import { CancelPolicyService } from '../services/commands/cancel-policy.service';
import { RenewPolicyService } from '../services/commands/renew-policy.service';
import { GetPolicyService } from '../services/queries/get-policy.service';
import { GetPolicyHistoryService } from '../services/queries/get-policy-history.service';
import { PrismaService } from '../../../database/prisma.service';
import { RenewalEngineService } from '../services/renewal-engine.service';
import { RenewalSchedulerCron } from '../crons/renewal-scheduler.cron';
import { IssuePolicyService } from '../services/commands/issue-policy.service';
import { BackOfficeQueueService } from '../services/queries/back-office-queue.service';
import { PolicyRepository } from '../repositories/policy.repository';
import { ResourceAuthorizationService } from '../../../common/services/resource-authorization.service';
import { EndorsementService } from '../../endorsements/services/endorsement.service';
import { RequestUser } from '../../auth/decorators/current-user.decorator';

describe('PoliciesController', () => {
  let controller: PoliciesController;
  let cancelService: CancelPolicyService;
  let renewService: RenewPolicyService;
  let getService: GetPolicyService;
  let historyService: GetPolicyHistoryService;
  let backOfficeQueueService: BackOfficeQueueService;
  let issuePolicyService: IssuePolicyService;
  let endorsementService: EndorsementService;
  let policyRepo: PolicyRepository;

  const mockUser: RequestUser = {
    id: 'user-123',
    userId: 'user-123',
    email: 'underwriter@jestpolicy.com',
    role: RoleType.BACK_OFFICE,
    firstName: 'Test',
    lastName: 'Underwriter',
    organizationId: 'org-1',
    companyId: 'org-1',
    branchId: 'branch-1',
    teamId: 'team-1',
    roles: [RoleType.BACK_OFFICE],
    permissions: ['POLICIES_READ', 'POLICIES_WRITE'],
    workspaces: ['OPERATIONS'],
    status: UserStatus.ACTIVE,
  };

  const mockPolicyResponse = {
    id: 'policy-123',
    policyNumber: 'POL-000001',
    status: PolicyStatus.ACTIVE,
    quotationId: 'quote-123',
    contactId: 'contact-123',
    accountId: null,
    premiumAmount: 11800,
    effectiveDate: new Date(),
    expiryDate: new Date(),
    createdById: 'user-123',
    updatedById: 'user-123',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [PoliciesController],
      providers: [
        {
          provide: CancelPolicyService,
          useValue: {
            execute: jest.fn().mockResolvedValue({
              ...mockPolicyResponse,
              status: PolicyStatus.CANCELLED,
            }),
          },
        },
        {
          provide: RenewPolicyService,
          useValue: {
            execute: jest.fn().mockResolvedValue(mockPolicyResponse),
          },
        },
        {
          provide: GetPolicyService,
          useValue: {
            executeOne: jest.fn().mockResolvedValue(mockPolicyResponse),
            executeAll: jest.fn().mockResolvedValue([mockPolicyResponse]),
          },
        },
        {
          provide: GetPolicyHistoryService,
          useValue: { execute: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: PrismaService,
          useValue: {
            policy: {
              findMany: jest.fn().mockResolvedValue([mockPolicyResponse]),
              count: jest.fn().mockResolvedValue(1),
            },
          },
        },
        {
          provide: RenewalEngineService,
          useValue: {
            getRenewalKpis: jest.fn().mockResolvedValue({}),
            getRenewalQueue: jest.fn().mockResolvedValue({ data: [], meta: {}, summary: {} }),
            getRenewalPipeline: jest.fn().mockResolvedValue([]),
            markRenewalLost: jest.fn().mockResolvedValue({ success: true }),
            triggerManualReminder: jest
              .fn()
              .mockResolvedValue({ success: true }),
            escalateRenewal: jest.fn().mockResolvedValue({ success: true }),
          },
        },
        {
          provide: RenewalSchedulerCron,
          useValue: {
            runManually: jest.fn().mockResolvedValue({ triggered: true }),
          },
        },
        {
          provide: IssuePolicyService,
          useValue: {
            execute: jest.fn().mockResolvedValue(mockPolicyResponse),
          },
        },
        {
          provide: BackOfficeQueueService,
          useValue: {
            validateIssuanceGates: jest
              .fn()
              .mockResolvedValue({ allowed: true }),
          },
        },
        {
          provide: PolicyRepository,
          useValue: {
            findDetail: jest.fn().mockResolvedValue(mockPolicyResponse),
            findPaginated: jest
              .fn()
              .mockResolvedValue({ items: [mockPolicyResponse], total: 1 }),
            updateStatus: jest.fn().mockResolvedValue(mockPolicyResponse),
          },
        },
        {
          provide: EndorsementService,
          useValue: {
            createEndorsement: jest.fn().mockResolvedValue({
              id: 'end-change-1',
              status: 'REQUESTED',
              type: 'GENERAL_CHANGE',
            }),
          },
        },
        {
          provide: ResourceAuthorizationService,
          useValue: {
            authorize: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get<PoliciesController>(PoliciesController);
    cancelService = module.get<CancelPolicyService>(CancelPolicyService);
    renewService = module.get<RenewPolicyService>(RenewPolicyService);
    getService = module.get<GetPolicyService>(GetPolicyService);
    historyService = module.get<GetPolicyHistoryService>(
      GetPolicyHistoryService,
    );
    backOfficeQueueService = module.get<BackOfficeQueueService>(
      BackOfficeQueueService,
    );
    issuePolicyService = module.get<IssuePolicyService>(IssuePolicyService);
    endorsementService = module.get<EndorsementService>(EndorsementService);
    policyRepo = module.get<PolicyRepository>(PolicyRepository);
  });

  describe('Happy Path', () => {
    it('should find one policy', async () => {
      const result = await controller.findOne('policy-123', mockUser);
      expect(result).toEqual(mockPolicyResponse);
      expect(getService.executeOne).toHaveBeenCalledWith(
        'policy-123',
        mockUser,
      );
    });

    it('should cancel a policy', async () => {
      const result = await controller.cancel(
        'policy-123',
        'Customer request',
        mockUser,
      );
      expect(cancelService.execute).toHaveBeenCalledWith(
        'policy-123',
        'Customer request',
        mockUser.id,
        mockUser,
      );
    });

    it('should issue policy directly through validateIssuanceGates and IssuePolicyService via POST /policies/issue', async () => {
      const dto = { quotationId: 'quote-100', issueSource: 'DIRECT_ISSUANCE' };

      const result = await controller.issuePolicyDirect(dto, mockUser);
      expect(backOfficeQueueService.validateIssuanceGates).toHaveBeenCalledWith(
        'quote-100',
        mockUser,
      );
      expect(issuePolicyService.execute).toHaveBeenCalledWith(
        expect.objectContaining({ quotationId: 'quote-100' }),
        mockUser.id,
        mockUser,
      );
      expect(result).toEqual(mockPolicyResponse);
    });

    it('should create policy through validateIssuanceGates and IssuePolicyService via POST /policies', async () => {
      const dto = { quotationId: 'quote-100' };

      const result = await controller.createPolicyRoot(dto, mockUser);
      expect(backOfficeQueueService.validateIssuanceGates).toHaveBeenCalledWith(
        'quote-100',
        mockUser,
      );
      expect(issuePolicyService.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          quotationId: 'quote-100',
          issueSource: 'POLICY_CONVERSION',
        }),
        mockUser.id,
        mockUser,
      );
      expect(result).toEqual(mockPolicyResponse);
    });

    it('should delegate GET /policies/renewals/upcoming to canonical RenewalEngineService.getRenewalQueue', async () => {
      const renewalEngine = (controller as any).renewalEngineService;
      const queueSpy = jest
        .spyOn(renewalEngine, 'getRenewalQueue')
        .mockResolvedValueOnce({ data: [{ id: 'pol-1', customerName: 'Ananya Rao' }], meta: {}, summary: {} });

      const result = await controller.getUpcomingRenewals('7_DAYS', mockUser);
      expect(queueSpy).toHaveBeenCalledWith(mockUser, { urgency: '7_DAYS', limit: 50 });
      expect(result).toEqual([{ id: 'pol-1', customerName: 'Ananya Rao' }]);
    });

    it('should delegate POST /policies/renewals/:id/lost to RenewalEngineService.markRenewalLost', async () => {
      const renewalEngine = (controller as any).renewalEngineService;
      const lostSpy = jest
        .spyOn(renewalEngine, 'markRenewalLost')
        .mockResolvedValueOnce({ success: true, policyId: 'pol-1' });

      const result = await controller.captureLostReason(
        'pol-1',
        { reason: 'Lost To Competitor', competitorName: 'Digit' },
        mockUser,
      );
      expect(lostSpy).toHaveBeenCalledWith(
        'pol-1',
        { reason: 'Lost To Competitor', competitorName: 'Digit' },
        mockUser,
      );
      expect(result).toEqual({ success: true, policyId: 'pol-1' });
    });

    it('should return deduplicated R-23 lifecycle KPIs scoped by reporting period', async () => {
      const prisma = (controller as any).prisma;
      const today = new Date();
      prisma.renewalTask = {
        findMany: jest
          .fn()
          // 1. pendingTasks (PENDING/QUOTED)
          .mockResolvedValueOnce([
            { policyId: 'pol-A', dueDate: today },
            { policyId: 'pol-A', dueDate: today }, // duplicate offset task
            { policyId: 'pol-B', dueDate: new Date(today.getTime() + 5 * 86400000) },
          ])
          // 2. lostTaskRows (CANCELLED)
          .mockResolvedValueOnce([{ policyId: 'pol-L1' }])
          // 3. opportunityTaskRows (PENDING/QUOTED distinct)
          .mockResolvedValueOnce([{ policyId: 'pol-A' }, { policyId: 'pol-B' }]),
      };
      prisma.policyRenewal = {
        findMany: jest.fn().mockResolvedValue([
          { policyId: 'pol-R1', premiumAmount: 15000 },
          { policyId: 'pol-R2', premiumAmount: 25000 },
        ]),
      };
      prisma.quotation = {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            { renewalOfPolicyId: 'pol-A' },
            { renewalOfPolicyId: 'pol-R1' },
            { renewalOfPolicyId: 'pol-R2' },
          ])
          .mockResolvedValueOnce([
            { renewalOfPolicyId: 'pol-R1' },
            { renewalOfPolicyId: 'pol-R2' },
          ]),
      };

      const kpis = await controller.getRenewalKpis(
        mockUser,
        '2026-01-01T00:00:00.000Z',
        '2026-12-31T23:59:59.000Z',
      );
      expect(kpis.dueToday).toBe(1);
      expect(kpis.in7Days).toBe(2);
      expect(kpis.renewalOpportunities).toBe(2);
      expect(kpis.quotationsGenerated).toBe(3);
      expect(kpis.quotationsAccepted).toBe(2);
      expect(kpis.policiesRenewed).toBe(2);
      expect(kpis.policiesLost).toBe(1);
      expect(kpis.recoveredPremiumAmount).toBe(40000);
      // Retention rate = 2 renewed / (2 renewed + 1 lost) = 66.7%
      expect(kpis.retentionRate).toBe(66.7);
      expect(kpis.conversionPercentage).toBe('66.7%');
      expect(kpis.reportingPeriod).toEqual({
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-12-31T23:59:59.000Z',
      });
    });
  });

  describe('Unauthorized', () => {
    it('should throw UnauthorizedException when credentials fail', async () => {
      jest
        .spyOn(getService, 'executeOne')
        .mockRejectedValueOnce(
          new UnauthorizedException('Unauthorized access'),
        );

      await expect(controller.findOne('policy-123', mockUser)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  describe('Forbidden', () => {
    it('should throw ForbiddenException when user cannot perform action', async () => {
      jest
        .spyOn(cancelService, 'execute')
        .mockRejectedValueOnce(new ForbiddenException('Access denied'));

      await expect(
        controller.cancel('policy-123', 'Comments', mockUser),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Not Found', () => {
    it('should throw NotFoundException when policy is missing', async () => {
      jest
        .spyOn(getService, 'executeOne')
        .mockRejectedValueOnce(new NotFoundException('Policy not found'));

      await expect(
        controller.findOne('policy-nonexistent', mockUser),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
