import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { RenewalEngineService } from './renewal-engine.service';
import { PrismaService } from '../../../database/prisma.service';
import { getQueueToken } from '@nestjs/bullmq';
import { PolicyStatus } from '@prisma/client';

describe('RenewalEngineService (Iteration 10)', () => {
  let service: RenewalEngineService;
  let prisma: any;
  let queue: any;

  beforeEach(async () => {
    prisma = {
      policy: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ id: 'pol-1' }),
      },
      renewalTask: {
        create: jest.fn(),
        upsert: jest.fn().mockResolvedValue({ id: 'task-1' }),
      },
    };

    queue = {
      add: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RenewalEngineService,
        { provide: PrismaService, useValue: prisma },
        { provide: getQueueToken('renewal-reminders'), useValue: queue },
      ],
    }).compile();

    service = module.get<RenewalEngineService>(RenewalEngineService);
  });

  describe('calculateNextNCBSlab', () => {
    it('should correctly increment NCB according to IRDAI slabs', () => {
      expect(service.calculateNextNCBSlab(0)).toBe(20);
      expect(service.calculateNextNCBSlab(20)).toBe(25);
      expect(service.calculateNextNCBSlab(25)).toBe(35);
      expect(service.calculateNextNCBSlab(35)).toBe(45);
      expect(service.calculateNextNCBSlab(45)).toBe(50);
      expect(service.calculateNextNCBSlab(50)).toBe(50);
    });
  });

  describe('findPoliciesRequiringRenewal', () => {
    it('should query active policies expiring within target days without pending tasks', async () => {
      const mockPolicies = [
        { id: 'pol-1', policyNumber: 'POL-1', status: PolicyStatus.ACTIVE },
      ];
      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const result = await service.findPoliciesRequiringRenewal(30);

      expect(result).toEqual(mockPolicies);
      expect(prisma.policy.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: PolicyStatus.ACTIVE,
          }),
        }),
      );
    });
  });

  describe('createRenewalRecord', () => {
    it('should create a renewal task with due date matching policy expiry', async () => {
      const expiryDate = new Date('2026-10-15');
      prisma.policy.findUnique.mockResolvedValue({
        id: 'pol-1',
        expiryDate,
      });

      await service.createRenewalRecord('pol-1', 'agent-1');

      expect(prisma.renewalTask.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            policyId: 'pol-1',
            agentId: 'agent-1',
            dueDate: expiryDate,
            status: 'PENDING',
            priority: 'MEDIUM',
          }),
        }),
      );
    });
  });

  describe('getRenewalQueue', () => {
    it('should calculate rolled-over NCB and mark urgency correctly', async () => {
      const now = new Date();
      const in5Days = new Date(now.getTime() + 5 * 86400000);

      const mockPolicies = [
        {
          id: 'pol-10',
          policyNumber: 'POL-M-10',
          premiumAmount: 20000,
          expiryDate: in5Days,
          contact: {
            firstName: 'Amit',
            lastName: 'Patel',
            phone: '9876543210',
          },
          claims: [], // No claims
          quotation: { ncbPercentage: 20, insurerName: 'Tata AIG' },
          renewalTasks: [],
        },
      ];

      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const result = await service.getRenewalQueue();

      expect(result.data).toHaveLength(1);
      const item = result.data[0];
      expect(item.urgency).toBe('CRITICAL'); // <= 7 days
      expect(item.currentNcb).toBe(20);
      expect(item.nextNcb).toBe(25); // incremented from 20 to 25
      expect(item.estimatedRenewalPremium).toBe(15000); // 20000 * (1 - 0.25)
      expect(result.summary.criticalCount).toBe(1);
    });

    it('should reset NCB to 0 if claims are reported in prior year', async () => {
      const now = new Date();
      const in20Days = new Date(now.getTime() + 20 * 86400000);

      const mockPolicies = [
        {
          id: 'pol-11',
          policyNumber: 'POL-M-11',
          premiumAmount: 20000,
          expiryDate: in20Days,
          contact: { firstName: 'Sara', lastName: 'Ali' },
          claims: [{ id: 'clm-1', status: 'SETTLED' }], // Claim reported!
          quotation: { ncbPercentage: 35 },
          renewalTasks: [],
        },
      ];

      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const result = await service.getRenewalQueue();

      const item = result.data[0];
      expect(item.urgency).toBe('MEDIUM'); // 20 days
      expect(item.nextNcb).toBe(0); // Reset to 0 due to claim!
      expect(item.estimatedRenewalPremium).toBe(20000);
    });

    it('should sort policies strictly ascending by days remaining (fewest days left on top, more renewal days last)', async () => {
      const now = new Date();
      const in365Days = new Date(now.getTime() + 365 * 86400000);
      const in5Days = new Date(now.getTime() + 5 * 86400000);
      const in25Days = new Date(now.getTime() + 25 * 86400000);

      const mockPolicies = [
        {
          id: 'pol-new',
          policyNumber: 'POL-NEW-365',
          premiumAmount: 12000,
          expiryDate: in365Days,
          contact: { firstName: 'New', lastName: 'Customer' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          renewalTasks: [],
        },
        {
          id: 'pol-soon',
          policyNumber: 'POL-SOON-5',
          premiumAmount: 15000,
          expiryDate: in5Days,
          contact: { firstName: 'Urgent', lastName: 'Customer' },
          claims: [],
          quotation: { ncbPercentage: 35 },
          renewalTasks: [],
        },
        {
          id: 'pol-mid',
          policyNumber: 'POL-MID-25',
          premiumAmount: 18000,
          expiryDate: in25Days,
          contact: { firstName: 'Medium', lastName: 'Customer' },
          claims: [],
          quotation: { ncbPercentage: 25 },
          renewalTasks: [],
        },
      ];

      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const result = await service.getRenewalQueue();

      expect(result.data).toHaveLength(3);
      // Soonest expiry (5 days) must be on TOP (index 0)
      expect(result.data[0].policyNumber).toBe('POL-SOON-5');
      expect(result.data[0].daysRemaining).toBeLessThanOrEqual(5);

      // Mid expiry (25 days) next
      expect(result.data[1].policyNumber).toBe('POL-MID-25');

      // Newly issued policy with 365 days must be LAST (at the bottom)
      expect(result.data[2].policyNumber).toBe('POL-NEW-365');
      expect(result.data[2].daysRemaining).toBeGreaterThan(300);
      expect(result.data[2].urgency).toBe('LOW');
    });

    it('should filter queue items by < 7 days and < 15 days correctly', async () => {
      const now = new Date();
      const in5Days = new Date(now.getTime() + 5 * 86400000);
      const in12Days = new Date(now.getTime() + 12 * 86400000);
      const in25Days = new Date(now.getTime() + 25 * 86400000);

      const mockPolicies = [
        {
          id: 'pol-5',
          policyNumber: 'POL-5',
          expiryDate: in5Days,
          contact: { firstName: 'Five' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          renewalTasks: [],
        },
        {
          id: 'pol-12',
          policyNumber: 'POL-12',
          expiryDate: in12Days,
          contact: { firstName: 'Twelve' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          renewalTasks: [],
        },
        {
          id: 'pol-25',
          policyNumber: 'POL-25',
          expiryDate: in25Days,
          contact: { firstName: 'TwentyFive' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          renewalTasks: [],
        },
      ];

      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      // Filter < 7 days
      const result7 = await service.getRenewalQueue(undefined, { urgency: '7_DAYS' });
      expect(result7.data).toHaveLength(1);
      expect(result7.data[0].policyNumber).toBe('POL-5');

      // Filter < 15 days (includes 5 days and 12 days)
      const result15 = await service.getRenewalQueue(undefined, { urgency: '15_DAYS' });
      expect(result15.data).toHaveLength(2);
      expect(result15.data.map((p: any) => p.policyNumber)).toEqual(['POL-5', 'POL-12']);

      // Filter DUE_TODAY strictly matches today's expiry
      const mockWithToday = [
        {
          id: 'pol-today',
          policyNumber: 'POL-TODAY',
          expiryDate: now,
          contact: { firstName: 'Today' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          renewalTasks: [],
        },
        ...mockPolicies,
      ];
      prisma.policy.findMany.mockResolvedValue(mockWithToday);
      const resultToday = await service.getRenewalQueue(undefined, { urgency: 'DUE_TODAY' });
      expect(resultToday.data).toHaveLength(1);
      expect(resultToday.data[0].policyNumber).toBe('POL-TODAY');
      expect(resultToday.summary.dueTodayCount).toBe(1);
    });

    it('should not mark fresh policies as escalated unless priority is CRITICAL', async () => {
      const now = new Date();
      const in364Days = new Date(now.getTime() + 364 * 86400000);

      const mockPolicies = [
        {
          id: 'pol-fresh',
          policyNumber: 'POL-FRESH',
          expiryDate: in364Days,
          contact: { firstName: 'Fresh' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          // Even if task has HIGH priority, it's not overdue and not CRITICAL
          renewalTasks: [{ priority: 'HIGH' }],
        },
        {
          id: 'pol-escalated',
          policyNumber: 'POL-ESCALATED',
          expiryDate: in364Days,
          contact: { firstName: 'Escalated' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          // Explicitly escalated
          renewalTasks: [{ priority: 'CRITICAL' }],
        },
      ];

      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const result = await service.getRenewalQueue();
      const freshItem = result.data.find((p: any) => p.policyNumber === 'POL-FRESH');
      const escalatedItem = result.data.find((p: any) => p.policyNumber === 'POL-ESCALATED');

      expect(freshItem?.escalated).toBe(false);
      expect(escalatedItem?.escalated).toBe(true);
    });

    it('should use earlier expiry date when policy has short expiryDate despite distant odExpiryDate', async () => {
      const now = new Date();
      const in6Days = new Date(now.getTime() + 6 * 86400000);
      const in365Days = new Date(now.getTime() + 365 * 86400000);

      const mockPolicies = [
        {
          id: 'pol-short',
          policyNumber: 'POL-SHORT-7DAYS',
          expiryDate: in6Days,
          odExpiryDate: in365Days,
          contact: { firstName: 'ShortTerm' },
          claims: [],
          quotation: { ncbPercentage: 20 },
          renewalTasks: [],
        },
      ];

      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const result = await service.getRenewalQueue();
      expect(result.data).toHaveLength(1);
      const item = result.data[0];
      expect(item.daysRemaining).toBeLessThanOrEqual(7);
      expect(item.urgency).toBe('CRITICAL');
    });

    it('should paginate cleanly beyond 100 policies and return accurate productType counts', async () => {
      const now = new Date();
      const mockPolicies = Array.from({ length: 105 }, (_, idx) => ({
        id: `pol-${idx + 1}`,
        policyNumber: `POL-PAG-${idx + 1}`,
        policyType: idx < 5 ? 'HEALTH' : idx < 8 ? 'LIFE' : 'COMPREHENSIVE',
        expiryDate: new Date(now.getTime() + (idx + 1) * 86400000),
        premiumAmount: 10000,
        contactId: `c-${idx + 1}`,
        contact: { firstName: 'Customer', lastName: `${idx + 1}` },
        claims: [],
        quotation: { ncbPercentage: 20 },
      }));
      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const page1 = await service.getRenewalQueue(undefined, { page: 1, limit: 25 });
      expect(page1.data).toHaveLength(25);
      expect(page1.meta).toEqual({ page: 1, limit: 25, total: 105, totalPages: 5 });
      expect(page1.summary.totalExpiring).toBe(105);
      expect(page1.summary.healthCount).toBe(5);
      expect(page1.summary.lifeCount).toBe(3);
      expect(page1.summary.motorCount).toBe(97);

      const page5 = await service.getRenewalQueue(undefined, { page: 5, limit: 25 });
      expect(page5.data).toHaveLength(5);
      expect(page5.data[0].policyNumber).toBe('POL-PAG-101');

      const healthOnly = await service.getRenewalQueue(undefined, { productType: 'HEALTH', page: 1, limit: 25 });
      expect(healthOnly.data).toHaveLength(5);
      expect(healthOnly.meta.total).toBe(5);
      expect(healthOnly.summary.totalExpiring).toBe(105);
    });

    it('should restrict queue to open renewals (overdue and <= 45 days) when maxDays=45', async () => {
      const now = new Date();
      const mockPolicies = [
        {
          id: 'pol-overdue',
          policyNumber: 'POL-OVERDUE',
          expiryDate: new Date(now.getTime() - 10 * 86400000),
          premiumAmount: 10000,
          contact: { firstName: 'Overdue', lastName: 'User' },
          claims: [],
          quotation: { ncbPercentage: 20 },
        },
        {
          id: 'pol-open-44',
          policyNumber: 'POL-OPEN-44',
          expiryDate: new Date(now.getTime() + 44 * 86400000),
          premiumAmount: 10000,
          contact: { firstName: 'Open', lastName: 'User' },
          claims: [],
          quotation: { ncbPercentage: 20 },
        },
        {
          id: 'pol-locked-47',
          policyNumber: 'POL-LOCKED-47',
          expiryDate: new Date(now.getTime() + 47 * 86400000),
          premiumAmount: 10000,
          contact: { firstName: 'Locked', lastName: 'User' },
          claims: [],
          quotation: { ncbPercentage: 20 },
        },
      ];
      prisma.policy.findMany.mockResolvedValue(mockPolicies);

      const result = await service.getRenewalQueue(undefined, { maxDays: 45 });
      expect(prisma.policy.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: expect.arrayContaining([
              expect.objectContaining({
                OR: [
                  { expiryDate: { lte: expect.any(Date) } },
                  { odExpiryDate: { lte: expect.any(Date) } },
                ],
              }),
            ]),
          }),
        }),
      );
      expect(result.data.map((p: any) => p.policyNumber)).toEqual([
        'POL-OVERDUE',
        'POL-OPEN-44',
      ]);
      expect(result.meta.total).toBe(2);
    });
  });

  describe('calculateStatutoryDepreciation & calculateRevisedIdv', () => {
    it('should derive statutory IDV depreciation per IRDAI GR.8 age schedule', () => {
      expect(service.calculateStatutoryDepreciation(0)).toBe(5);
      expect(service.calculateStatutoryDepreciation(1)).toBe(15);
      expect(service.calculateStatutoryDepreciation(2)).toBe(20);
      expect(service.calculateStatutoryDepreciation(3)).toBe(30);
      expect(service.calculateStatutoryDepreciation(4)).toBe(40);
      expect(service.calculateStatutoryDepreciation(5)).toBe(50);
      expect(() => service.calculateStatutoryDepreciation(6)).toThrow(BadRequestException);
      expect(() => service.calculateStatutoryDepreciation(10)).toThrow(BadRequestException);
    });

    it('requires manual mutually agreed IDV for vehicles older than five years', () => {
      expect(() => service.calculateRevisedIdv(500000, 6)).toThrow(BadRequestException);
    });

    it('should compute revised IDV applying statutory step down', () => {
      const res = service.calculateRevisedIdv(500000, 2);
      expect(res.depreciationPercentage).toBe(20);
      expect(res.revisedIdv).toBe(470588); // 500000 * (1 - 20%) / (1 - 15%)
    });
  });

  describe('calculateRenewalPricing', () => {
    it('should calculate renewal pricing with NCB progression and statutory TP unchanged', () => {
      const pricing = service.calculateRenewalPricing({
        prevSumInsured: 500000,
        prevBasePremium: 10000,
        prevNcb: 20,
        hasClaims: false,
        vehicleAgeYears: 2,
      });

      expect(pricing.nextNcb).toBe(25); // 20 -> 25
      expect(pricing.depreciationPercentage).toBe(20);
      // Canonical rule: OD and TP are preserved undiscounted; NCB is metadata (25%)
      expect(pricing.revisedOd).toBe(6500);
      expect(pricing.revisedTp).toBe(3500);
      expect(pricing.revisedBase).toBe(10000);
      // GST base is gross components before discount: 6500 * 0.18 + 3500 * 0.18 = 1800
      expect(pricing.gstAmount).toBe(1800);
      expect(pricing.totalPremium).toBe(11800);
    });

    it('should reset NCB to 0 when previous claims exist', () => {
      const pricing = service.calculateRenewalPricing({
        prevSumInsured: 400000,
        prevBasePremium: 8000,
        prevNcb: 35,
        hasClaims: true,
        vehicleAgeYears: 3,
      });

      expect(pricing.nextNcb).toBe(0);
      // OD gets 0% discount
      expect(pricing.revisedOd).toBe(Math.round(8000 * 0.65));
      expect(pricing.revisedTp).toBe(Math.round(8000 * 0.35));
    });

    it('should handle vehicles older than five years gracefully by applying mutually agreed IDV', () => {
      const pricing = service.calculateRenewalPricing({
        prevSumInsured: 500000,
        prevBasePremium: 10000,
        prevNcb: 20,
        hasClaims: false,
        vehicleAgeYears: 7,
      });

      expect(pricing.nextNcb).toBe(25);
      expect(pricing.revisedIdv).toBe(450000); // 10% mutually agreed reduction
      expect(pricing.depreciationPercentage).toBe(10);
      expect(pricing.totalPremium).toBe(11800);
    });
  });

  describe('triggerManualReminder', () => {
    it('REQ-5: should reject reminder when policy expires in > 90 days with BadRequestException', async () => {
      const futureExpiry = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000);
      prisma.policy.findUnique.mockResolvedValue({
        id: 'pol-distant',
        policyNumber: 'POL-DISTANT',
        expiryDate: futureExpiry,
        contactId: 'c-1',
      });

      await expect(
        service.triggerManualReminder('pol-distant', 'agent-1'),
      ).rejects.toThrow(BadRequestException);
    });

    it('should add immediate reminder job to BullMQ queue', async () => {
      prisma.policy.findUnique.mockResolvedValue({
        id: 'pol-1',
        policyNumber: 'POL-1',
        expiryDate: new Date(),
        contactId: 'c-1',
      });

      const result = await service.triggerManualReminder('pol-1', 'agent-1');

      expect(result.success).toBe(true);
      expect(queue.add).toHaveBeenCalledWith(
        'send-renewal-reminder',
        expect.objectContaining({
          policyId: 'pol-1',
          isManualTrigger: true,
        }),
      );
    });
  });
});
