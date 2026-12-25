import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { RenewalEngineService } from './renewal-engine.service';
import {
  resolveEffectiveRenewalExpiry,
  resolveRenewalConfiguration,
  resolveRenewalDates,
} from '../utils/renewal-record-resolver';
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
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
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
      expect(item.nextNcb).toBe(25); // incremented from 20 to 25 (underwriting metadata)
      expect(item.lastPremium).toBe(20000);
      // R-04 FIX: Never discount the full previous policy premium (TP + GST) by NCB
      expect(item.estimatedRenewalPremium).toBeNull();
      expect(item.pricingSource).toBe('REQUIRES_RATING_ENGINE');
      expect(item.pricingStatus).toBe('PENDING_QUOTE');
      expect(item.referenceOnly).toBe(true);
      expect(result.summary.criticalCount).toBe(1);
    });

    it('should use authoritative linked renewal quotation total when quoted and skip NCB for TP-only', async () => {
      const now = new Date();
      const in10Days = new Date(now.getTime() + 10 * 86400000);

      prisma.policy.findMany.mockResolvedValue([
        {
          id: 'pol-quoted',
          policyNumber: 'POL-QUOTED',
          policyType: 'PACKAGE_COMPREHENSIVE',
          premiumAmount: 20000,
          expiryDate: in10Days,
          contact: { firstName: 'Rhea', lastName: 'Nair' },
          claims: [],
          quotation: {
            ncbPercentage: 20,
            insurerName: 'Tata AIG',
            calculationVersion: 'motor-v4-payable-discount',
            calculationSnapshot: {
              calculationVersion: 'motor-v4-payable-discount',
              inputs: { policyType: 'PACKAGE_COMPREHENSIVE', effectiveNcb: 20, tpTenure: 1 },
              outputs: {
                baseOdPremium: 15635,
                baseTpPremium: 3416,
                paPremium: 275,
                grossBasePremium: 19326,
                totalGst: 3478.68,
                totalDiscountAmount: 0,
                finalPayableAmount: 22804.68,
              },
            },
          },
          renewalQuotes: [
            {
              id: 'rq-1',
              quotationCode: 'QT-REN-1',
              totalPremium: 21500.5,
              calculationVersion: 'motor-v4-payable-discount',
              status: 'DRAFT',
            },
          ],
          renewalTasks: [],
        },
        {
          id: 'pol-tp',
          policyNumber: 'POL-TP-ONLY',
          policyType: 'THIRD_PARTY_ONLY',
          premiumAmount: 4030.88,
          expiryDate: in10Days,
          contact: { firstName: 'Vikram', lastName: 'Rao' },
          claims: [],
          quotation: { ncbPercentage: 20, insurerName: 'New India', policyType: 'THIRD_PARTY_ONLY' },
          renewalQuotes: [],
          renewalTasks: [],
        },
      ]);

      const result = await service.getRenewalQueue();
      const quoted = result.data.find((d: any) => d.id === 'pol-quoted');
      expect(quoted.estimatedRenewalPremium).toBe(21500.5);
      expect(quoted.pricingSource).toBe('RENEWAL_QUOTATION');
      expect(quoted.pricingStatus).toBe('QUOTED');
      expect(quoted.referenceOnly).toBe(false);
      expect(quoted.renewalQuoteId).toBe('rq-1');
      expect(quoted.previousPricingBreakdown).toEqual(
        expect.objectContaining({
          odGross: 15635,
          tpGross: 3416,
          paGross: 275,
          totalGst: 3478.68,
          finalPayable: 22804.68,
          calculationVersion: 'motor-v4-payable-discount',
        }),
      );

      const tpOnly = result.data.find((d: any) => d.id === 'pol-tp');
      expect(tpOnly.currentNcb).toBeNull();
      expect(tpOnly.nextNcb).toBeNull();
      expect(tpOnly.estimatedRenewalPremium).toBeNull();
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
      expect(item.lastPremium).toBe(20000);
      expect(item.estimatedRenewalPremium).toBeNull();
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
      expect(page1.meta).toMatchObject({
        page: 1,
        limit: 25,
        total: 105,
        totalPages: 5,
        paginationMode: 'DB_PREFILTERED_ENRICHED',
      });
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
                  { tpExpiryDate: { lte: expect.any(Date) } },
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

    it('R-02/R-03: resolves customer identity across Policy.customer and Contact.customer without fabricating fallbacks', async () => {
      const now = new Date();
      const in10Days = new Date(now.getTime() + 10 * 86400000);

      prisma.policy.findMany.mockResolvedValue([
        {
          id: 'pol-migrated',
          policyNumber: 'POL-MIG-1',
          actualPolicyNumber: 'ACT-MIG-1',
          policyType: 'COMPREHENSIVE',
          expiryDate: in10Days,
          premiumAmount: 14500,
          contactId: 'cont-1',
          contact: {
            id: 'cont-1',
            firstName: '',
            lastName: '',
            phone: null,
            email: null,
            customer: {
              id: 'cust-mig-1',
              firstName: 'Kavita',
              lastName: 'Deshmukh',
              mobile: '9845011223',
              email: 'kavita@example.com',
              addressLine1: '12 MG Road',
              city: 'Belagavi',
              state: 'Karnataka',
              pincode: '590001',
            },
          },
          customer: null,
          vehicle: { registrationNumber: 'KA22AB1234', category: 'PRIVATE_CAR' },
          claims: [],
          quotation: { ncbPercentage: 0, insurerName: 'Bajaj Allianz' },
          renewalTasks: [{ id: 'task-mig-1', status: 'PENDING', priority: 'HIGH' }],
        },
        {
          id: 'pol-incomplete',
          policyNumber: 'POL-INC-2',
          policyType: 'COMPREHENSIVE',
          expiryDate: in10Days,
          premiumAmount: null,
          contactId: 'cont-2',
          contact: null,
          customer: null,
          vehicle: null,
          claims: [],
          quotation: {},
          renewalTasks: [],
        },
      ]);

      const result = await service.getRenewalQueue();
      expect(result.data).toHaveLength(2);

      const migrated = result.data.find((d: any) => d.id === 'pol-migrated');
      expect(migrated.policyNumber).toBe('ACT-MIG-1');
      expect(migrated.customerId).toBe('cust-mig-1');
      expect(migrated.customerName).toBe('Kavita Deshmukh');
      expect(migrated.customerPhone).toBe('9845011223');
      expect(migrated.customerAddress?.formatted).toContain('Belagavi');
      expect(migrated.currentNcb).toBe(0); // Preserves explicit 0% NCB rather than fabricating 20%
      expect(migrated.nextNcb).toBe(20);
      expect(migrated.insurerName).toBe('Bajaj Allianz');
      // R-27/R-28: Profile fallback without issued Policy snapshot is NOT postal-eligible until verified
      expect(migrated.postalNoticeReady).toBe(false);
      expect(migrated.addressResolution.addressSource).toBe('CUSTOMER_PROFILE');
      expect(migrated.addressResolution.postalEligible).toBe(false);
      expect(migrated.addressResolution.isVerified).toBe(false);
      expect(migrated.missingPostalFields).toContain('customerAddressVerification');
      expect(migrated.dataQualityStatus).toBe('COMPLETE');
      expect(migrated.renewalTaskId).toBe('task-mig-1');

      const incomplete = result.data.find((d: any) => d.id === 'pol-incomplete');
      expect(incomplete.customerName).toBeNull();
      expect(incomplete.insurerName).toBeNull();
      expect(incomplete.registrationNumber).toBeNull();
      expect(incomplete.currentNcb).toBeNull();
      expect(incomplete.nextNcb).toBeNull();
      expect(incomplete.lastPremium).toBeNull();
      expect(incomplete.estimatedRenewalPremium).toBeNull();
      expect(incomplete.postalNoticeReady).toBe(false);
      expect(incomplete.dataQualityStatus).toBe('INCOMPLETE');
      expect(incomplete.missingMandatoryFields).toEqual(
        expect.arrayContaining([
          'customerName',
          'insurerName',
          'lastPremium',
          'registrationNumber',
          'currentNcb',
        ]),
      );
      expect(incomplete.missingPostalFields).toEqual(
        expect.arrayContaining(['customerName', 'insurerName', 'customerAddress']),
      );
    });

    it('R-34 & R-39: excludes REJECTED claims from NCB reset and pushes search filter into Prisma query', async () => {
      const in10Days = new Date(Date.now() + 10 * 86400000);
      prisma.policy.findMany.mockResolvedValueOnce([
        {
          id: 'pol-rej',
          policyNumber: 'POL-REJ-QUEUE',
          policyType: 'PACKAGE_COMPREHENSIVE',
          expiryDate: in10Days,
          premiumAmount: 18000,
          claims: [{ id: 'c1', status: 'REJECTED' }],
          quotation: { ncbPercentage: 20, insurerName: 'HDFC ERGO' },
          vehicle: { registrationNumber: 'KA01AA1234', category: 'PRIVATE_CAR' },
          contact: { firstName: 'Raj', lastName: 'Verma' },
          renewalTasks: [],
          renewals: [],
          renewalQuotes: [],
        },
        {
          id: 'pol-settled',
          policyNumber: 'POL-SET-QUEUE',
          policyType: 'PACKAGE_COMPREHENSIVE',
          expiryDate: in10Days,
          premiumAmount: 18000,
          claims: [{ id: 'c2', status: 'SETTLED' }],
          quotation: { ncbPercentage: 20, insurerName: 'HDFC ERGO' },
          vehicle: { registrationNumber: 'KA01AA5678', category: 'PRIVATE_CAR' },
          contact: { firstName: 'Raj', lastName: 'Nair' },
          renewalTasks: [],
          renewals: [],
          renewalQuotes: [],
        },
      ]);

      const res = await service.getRenewalQueue(undefined, { search: 'Raj' });

      expect(prisma.policy.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: expect.arrayContaining([
              expect.objectContaining({
                OR: expect.arrayContaining([
                  { policyNumber: { contains: 'Raj', mode: 'insensitive' } },
                ]),
              }),
            ]),
          }),
        }),
      );
      expect(res.meta.paginationMode).toBe('DB_PREFILTERED_ENRICHED');
      expect(res.meta.dbPreFiltered).toBe(true);

      const rej = res.data.find((d: any) => d.id === 'pol-rej');
      const settled = res.data.find((d: any) => d.id === 'pol-settled');
      expect(rej.hasClaims).toBe(false);
      expect(rej.nextNcb).toBe(25);
      expect(settled.hasClaims).toBe(true);
      expect(settled.nextNcb).toBe(0);
    });
  });

  describe('markRenewalLost', () => {
    it('cancels renewal task and records audit log when invoked with policy ID', async () => {
      prisma.renewalTask.findFirst
        .mockResolvedValueOnce(null) // not matched as task.id
        .mockResolvedValueOnce({ id: 'task-99', policyId: 'pol-99' }); // latest task for policy
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-99',
        policyNumber: 'POL-99',
        expiryDate: new Date(),
      });
      prisma.renewalTask.update.mockResolvedValue({
        id: 'task-99',
        policyId: 'pol-99',
        status: 'CANCELLED',
        policy: { id: 'pol-99', policyNumber: 'POL-99' },
      });

      const res = await service.markRenewalLost(
        'pol-99',
        { reason: 'Lost To Competitor', competitorName: 'ICICI Lombard' },
        'agent-1',
      );

      expect(res.success).toBe(true);
      expect(res.policyId).toBe('pol-99');
      expect(prisma.renewalTask.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'task-99' },
          data: { status: 'CANCELLED' },
        }),
      );
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            entity: 'RENEWAL_LOSS',
            entityId: 'pol-99',
            newValue: expect.objectContaining({
              reason: 'Lost To Competitor',
              competitorName: 'ICICI Lombard',
            }),
          }),
        }),
      );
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
    it('fails closed when explicit OD/TP component premiums are missing (no fabricated 65/35 split)', () => {
      expect(() =>
        service.calculateRenewalPricing({
          prevSumInsured: 500000,
          prevBasePremium: 10000,
          prevNcb: 20,
          hasClaims: false,
          vehicleAgeYears: 2,
        }),
      ).toThrow(BadRequestException);
    });

    it('matches MotorCalculationService (motor-v4-payable-discount) to the paisa', () => {
      const pricing = service.calculateRenewalPricing({
        policyType: 'PACKAGE_COMPREHENSIVE',
        prevSumInsured: 500000,
        prevNcb: 20,
        hasClaims: false,
        vehicleAgeYears: 2,
        odPremium: 15635,
        tpPremium: 3416,
        paPremium: 275,
        gstRate: 0.18,
        commercialAdjustmentAmount: 2280.47,
        commercialAdjustmentDirection: 'SUBTRACT',
      });

      expect(pricing.calculationVersion).toBe('motor-v4-payable-discount');
      expect(pricing.nextNcb).toBe(25); // 20 -> 25 metadata
      expect(pricing.ncbDiscount).toBe(0);
      expect(pricing.depreciationPercentage).toBe(20);
      expect(pricing.idvBasis).toBe('IRDAI_GR8_STATUTORY');
      expect(pricing.revisedOd).toBe(15635);
      expect(pricing.revisedTp).toBe(3416);
      expect(pricing.revisedBase).toBe(19326);
      expect(pricing.gstAmount).toBe(3478.68);
      expect(pricing.payableBase).toBe(22804.68);
      expect(pricing.totalDiscount).toBe(2280.47);
      expect(pricing.totalPremium).toBe(20524.21);
    });

    it('should reset NCB to 0 when previous claims exist and support SAOD / TP-only', () => {
      const claimPricing = service.calculateRenewalPricing({
        prevSumInsured: 400000,
        odPremium: 5200,
        tpPremium: 2800,
        prevNcb: 35,
        hasClaims: true,
        vehicleAgeYears: 3,
      });
      expect(claimPricing.nextNcb).toBe(0);
      expect(claimPricing.revisedOd).toBe(5200);
      expect(claimPricing.revisedTp).toBe(2800);

      const tpOnly = service.calculateRenewalPricing({
        policyType: 'THIRD_PARTY_ONLY',
        tpPremium: 3416,
        tpTenure: 1,
        prevNcb: 25,
        hasClaims: false,
      });
      expect(tpOnly.revisedOd).toBe(0);
      expect(tpOnly.revisedIdv).toBe(0);
      expect(tpOnly.idvBasis).toBe('NOT_APPLICABLE');
      expect(tpOnly.nextNcb).toBe(0);
      expect(tpOnly.gstAmount).toBe(614.88);
      expect(tpOnly.totalPremium).toBe(4030.88);
    });

    it('should handle vehicles older than five years gracefully with explicit mutually agreed IDV basis', () => {
      const pricing = service.calculateRenewalPricing({
        prevSumInsured: 500000,
        odPremium: 6500,
        tpPremium: 3500,
        prevNcb: 20,
        hasClaims: false,
        vehicleAgeYears: 7,
      });

      expect(pricing.nextNcb).toBe(25);
      expect(pricing.revisedIdv).toBe(450000); // 10% mutually agreed reduction
      expect(pricing.depreciationPercentage).toBe(10);
      expect(pricing.idvBasis).toBe('MUTUALLY_AGREED_10_PERCENT_FALLBACK');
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
        expect.objectContaining({
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: false,
          removeOnFail: false,
        }),
      );
    });
  });

  describe('R-05 & R-06: canonical expiry and distinct renewal dates', () => {
    it('resolves expiry strictly by product type and coverage components', () => {
      const dec2026 = new Date('2026-12-15T00:00:00.000Z');
      const dec2028 = new Date('2028-12-15T00:00:00.000Z');
      const jun2026 = new Date('2026-06-15T00:00:00.000Z');

      const bundled = resolveEffectiveRenewalExpiry({
        policyType: 'PACKAGE_COMPREHENSIVE',
        odExpiryDate: dec2026,
        tpExpiryDate: dec2028,
        expiryDate: dec2028,
      });
      expect(bundled.effectiveExpiryDate.toISOString()).toBe(dec2026.toISOString());
      expect(bundled.component).toBe('OD');
      expect(bundled.isBundledMultiYearTp).toBe(true);

      const shortTerm = resolveEffectiveRenewalExpiry({
        policyType: 'PACKAGE_COMPREHENSIVE',
        odExpiryDate: dec2028,
        expiryDate: jun2026,
      });
      expect(shortTerm.effectiveExpiryDate.toISOString()).toBe(jun2026.toISOString());
      expect(shortTerm.component).toBe('POLICY');

      const tpOnly = resolveEffectiveRenewalExpiry({
        policyType: 'THIRD_PARTY_ONLY',
        odExpiryDate: jun2026,
        tpExpiryDate: dec2028,
        expiryDate: dec2028,
      });
      expect(tpOnly.effectiveExpiryDate.toISOString()).toBe(dec2028.toISOString());
      expect(tpOnly.component).toBe('TP');

      const health = resolveEffectiveRenewalExpiry({
        policyType: 'HEALTH',
        odExpiryDate: jun2026,
        expiryDate: dec2026,
      });
      expect(health.effectiveExpiryDate.toISOString()).toBe(dec2026.toISOString());
      expect(health.component).toBe('POLICY');
      expect(health.odExpiryDate).toBeNull();
    });

    it('separates policyExpiryDate, reminderDispatchDate, agentFollowUpDeadline, and quotationDeadline', () => {
      const expiry = new Date('2026-12-15T00:00:00.000Z');
      const dates = resolveRenewalDates(
        { policyType: 'PACKAGE_COMPREHENSIVE', expiryDate: expiry },
        30,
      );

      expect(dates.policyExpiryDate.toISOString()).toBe('2026-12-15T00:00:00.000Z');
      expect(dates.agentFollowUpDeadline.toISOString()).toBe('2026-12-15T00:00:00.000Z');
      expect(dates.reminderDispatchDate.toISOString()).toBe('2026-11-15T00:00:00.000Z');
      expect(dates.quotationDeadline.toISOString()).toBe('2026-12-08T00:00:00.000Z');
    });

    it('createRenewalRecord uses canonical earliest expiry instead of blindly preferring odExpiryDate', async () => {
      const earlierExpiry = new Date('2026-06-15T00:00:00.000Z');
      const laterOd = new Date('2027-12-15T00:00:00.000Z');
      prisma.policy.findUnique.mockResolvedValue({
        id: 'pol-r05',
        policyType: 'PACKAGE_COMPREHENSIVE',
        odExpiryDate: laterOd,
        expiryDate: earlierExpiry,
      });

      await service.createRenewalRecord('pol-r05', 'agent-1');
      expect(prisma.renewalTask.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            dueDate: earlierExpiry,
          }),
        }),
      );
    });
  });

  describe('R-07, R-08 & R-09: config precedence, single renewal case, durable RenewalJob', () => {
    it('resolves RenewalConfiguration by (productType, vehicleCategory) -> product -> global -> default', async () => {
      const mockPrismaCfg = {
        renewalConfiguration: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'cfg-global', policyType: null, vehicleCategory: null, reminderOffsets: [30, 7], lookAheadDays: 45, escalationDays: 2 },
            { id: 'cfg-health', policyType: 'HEALTH', vehicleCategory: null, reminderOffsets: [60, 30, 15], lookAheadDays: 75, escalationDays: 5 },
            { id: 'cfg-gcv', policyType: 'MOTOR', vehicleCategory: 'GCV', reminderOffsets: [45, 20, 5], lookAheadDays: 60, escalationDays: 3 },
          ]),
        },
      };

      const gcvCfg = await resolveRenewalConfiguration(mockPrismaCfg, { policyType: 'PACKAGE_COMPREHENSIVE', vehicleCategory: 'GCV' });
      expect(gcvCfg.source).toBe('PRODUCT_AND_CATEGORY');
      expect(gcvCfg.reminderOffsets).toEqual([45, 20, 5]);

      const healthCfg = await resolveRenewalConfiguration(mockPrismaCfg, { policyType: 'HEALTH' });
      expect(healthCfg.source).toBe('PRODUCT');
      expect(healthCfg.reminderOffsets).toEqual([60, 30, 15]);
      expect(healthCfg.lookAheadDays).toBe(75);

      const fallbackCarCfg = await resolveRenewalConfiguration(mockPrismaCfg, { policyType: 'PACKAGE_COMPREHENSIVE', vehicleCategory: 'PRIVATE_CAR' });
      expect(fallbackCarCfg.source).toBe('GLOBAL');
      expect(fallbackCarCfg.reminderOffsets).toEqual([30, 7]);
    });

    it('queueRenewalReminders persists durable RenewalJob with renewalCycle before BullMQ dispatch', async () => {
      const expiry = new Date(Date.now() + 40 * 86400000);
      const expectedCycle = expiry.getFullYear();
      prisma.renewalConfiguration = {
        findMany: jest.fn().mockResolvedValue([
          { id: 'cfg-m', policyType: 'MOTOR', vehicleCategory: null, reminderOffsets: [30, 7], lookAheadDays: 60, escalationDays: 3 },
        ]),
      };
      prisma.renewalJob = {
        upsert: jest.fn().mockResolvedValue({ id: 'rj-101' }),
      };
      prisma.policy.findUnique.mockResolvedValue({
        id: 'pol-dur-1',
        policyNumber: 'POL-DUR-1',
        policyType: 'PACKAGE_COMPREHENSIVE',
        expiryDate: expiry,
        contactId: 'c-1',
        createdById: 'u-1',
      });

      await service.queueRenewalReminders('pol-dur-1', expiry);

      expect(prisma.renewalJob.upsert).toHaveBeenCalledTimes(2);
      expect(prisma.renewalJob.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            policyId_renewalCycle_offsetDays: {
              policyId: 'pol-dur-1',
              renewalCycle: expectedCycle,
              offsetDays: 30,
            },
          },
        }),
      );
      expect(queue.add).toHaveBeenCalledWith(
        'send-renewal-reminder',
        expect.objectContaining({
          renewalJobId: 'rj-101',
          renewalCycle: expectedCycle,
          policyId: 'pol-dur-1',
          offsetDays: 30,
        }),
        expect.objectContaining({
          jobId: `renewal-reminder:pol-dur-1:${expectedCycle}:30`,
        }),
      );
    });

    it('supports status=RENEWED filter and reads CustomerAnalytics retention score without fabrication (R-21, R-25)', async () => {
      prisma.policy.findMany.mockResolvedValueOnce([
        {
          id: 'pol-ren-1',
          status: PolicyStatus.RENEWED,
          policyNumber: 'POL-REN-1',
          policyType: 'PACKAGE_COMPREHENSIVE',
          expiryDate: new Date('2026-11-01'),
          premiumAmount: 18000,
          contact: {
            firstName: 'Neha',
            lastName: 'Verma',
            analytics: {
              renewalProbability: 80,
              healthScore: 80,
              churnProbability: 20,
              lastCalculatedAt: new Date('2026-12-01'),
            },
          },
          claims: [],
          quotation: { insurerName: 'Tata AIG', ncbPercentage: 25 },
          renewals: [{ createdAt: new Date('2026-10-25'), premiumAmount: 19500 }],
        },
        {
          id: 'pol-ren-2',
          status: PolicyStatus.RENEWED,
          policyNumber: 'POL-REN-2',
          policyType: 'HEALTH',
          expiryDate: new Date('2026-11-10'),
          premiumAmount: 12000,
          contact: { firstName: 'Arun', lastName: 'K', analytics: null },
          claims: [],
          quotation: { insurerName: 'Star Health' },
          renewals: [],
        },
      ]);

      const res = await service.getRenewalQueue(undefined, { status: 'RENEWED' });
      expect(prisma.policy.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ status: PolicyStatus.RENEWED }),
        }),
      );
      expect(res.data).toHaveLength(2);
      const scored = res.data.find((d: any) => d.id === 'pol-ren-1');
      expect(scored.urgency).toBe('RENEWED');
      expect(scored.renewalProbability).toBe(80);
      expect(scored.retentionScore).toBe(4);
      expect(scored.retentionScoreSource).toBe('CUSTOMER_ANALYTICS');
      expect(scored.renewedPremium).toBe(19500);

      const unscored = res.data.find((d: any) => d.id === 'pol-ren-2');
      expect(unscored.renewalProbability).toBeNull();
      expect(unscored.retentionScore).toBeNull();
      expect(unscored.retentionScoreSource).toBe('NOT_CALCULATED');
    });

    it('excludes legacy policies that already have an active or renewed child policy in renewedPolicies', async () => {
      const expiredLastMonth = new Date(Date.now() - 30 * 86400000);
      prisma.policy.findMany.mockResolvedValueOnce([
        {
          id: 'pol-old-vinay',
          status: PolicyStatus.ACTIVE,
          policyNumber: 'VINAY-1234',
          policyType: 'PACKAGE_COMPREHENSIVE',
          expiryDate: expiredLastMonth,
          renewedPolicies: [
            { id: 'pol-child-vinay', status: PolicyStatus.ACTIVE },
          ],
          contact: { firstName: 'Vinay', lastName: 'Raikar' },
          claims: [],
          renewalTasks: [{ id: 't-old', status: 'PENDING' }],
          renewals: [],
          renewalQuotes: [],
        },
        {
          id: 'pol-open-1',
          status: PolicyStatus.ACTIVE,
          policyNumber: 'POL-OPEN-1',
          policyType: 'PACKAGE_COMPREHENSIVE',
          expiryDate: new Date(Date.now() + 10 * 86400000),
          renewedPolicies: [],
          contact: { firstName: 'Asha', lastName: 'Kulkarni' },
          claims: [],
          renewalTasks: [{ id: 't-open', status: 'PENDING' }],
          renewals: [],
          renewalQuotes: [],
        },
      ]);

      const res = await service.getRenewalQueue();
      expect(res.data.map((item: any) => item.id)).toEqual(['pol-open-1']);
      expect(prisma.policy.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: expect.arrayContaining([
              expect.objectContaining({
                renewedPolicies: {
                  none: expect.objectContaining({
                    deletedAt: null,
                  }),
                },
              }),
            ]),
          }),
        }),
      );
    });
  });
});
