import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { RenewalsController } from './renewals.controller';

describe('RenewalsController', () => {
  let controller: RenewalsController;
  let prisma: any;
  let scopeResolver: any;
  let numberingEngine: any;
  let renewalEngine: any;
  let motorCalculationService: any;

  const mockUser: any = {
    id: 'user-1',
    companyId: 'company-1',
    role: 'BACK_OFFICE',
  };

  beforeEach(() => {
    prisma = {
      policy: {
        findFirst: jest.fn(),
      },
      renewalTask: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        count: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      quotation: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      $transaction: jest.fn((cb: any) => cb(prisma)),
    };

    scopeResolver = {
      resolveScopeFilter: jest.fn().mockReturnValue({}),
    };

    numberingEngine = {
      generateNext: jest.fn().mockResolvedValue('REN-001'),
    };

    renewalEngine = {
      calculateNextNCBSlab: jest.fn((ncb) => (ncb < 20 ? 20 : ncb + 5)),
      calculateRevisedIdv: jest.fn((idv, age) => {
        if (age > 5) {
          throw new Error('Vehicles older than five years require a mutually agreed IDV; statutory depreciation cannot determine the renewal IDV automatically.');
        }
        return { revisedIdv: Math.round(idv * 0.85), depreciationPercentage: 15 };
      }),
      calculateRenewalPricing: jest.fn(() => ({
        revisedBase: 8000,
        gstAmount: 1440,
        totalPremium: 9440,
      })),
      markRenewalLost: jest.fn().mockResolvedValue({
        success: true,
        policyId: 'pol-1',
        reason: 'Lost To Competitor',
        competitorName: 'Digit',
        notes: 'Better OD rate',
      }),
    };

    motorCalculationService = {
      calculate: jest.fn(),
    };

    controller = new RenewalsController(
      prisma,
      scopeResolver,
      numberingEngine,
      renewalEngine,
      motorCalculationService,
    );
  });

  describe('getRenewalQuotePrefill', () => {
    it('returns prefill data with statutory IDV depreciation for vehicles <= 5 years', async () => {
      const mockPolicy = {
        id: 'pol-1',
        policyNumber: 'POL-2024-001',
        actualPolicyNumber: '366003312619050875',
        contactId: 'cont-1',
        companyId: 'company-1',
        expiryDate: new Date('2026-12-01'),
        policyType: 'PACKAGE',
        contact: { firstName: 'Sanjay', lastName: 'Chougala', email: 's@test.com', phone: '9740937566' },
        customer: null,
        vehicle: {
          id: 'veh-1',
          registrationNumber: 'KA23EB8759',
          category: 'PRIVATE_CAR',
          dateOfRegistration: new Date('2024-01-15'), // ~2 years old
        },
        quotation: {
          sumInsured: 500000,
          ncbPercentage: 20,
          insurerName: 'HDFC ERGO',
          insurerId: 'ins-1',
        },
        insurerDetail: null,
        endorsements: [],
        claims: [],
      };

      prisma.policy.findFirst.mockResolvedValue(mockPolicy);

      const result = await controller.getRenewalQuotePrefill('pol-1', mockUser);

      expect(result.success).toBe(true);
      expect(result.prefill.policyId).toBe('pol-1');
      expect(result.prefill.pricing.suggestedIdv).toBe(425000);
      expect(result.prefill.pricing.depreciationPercentage).toBe(15);
      expect(result.prefill.vehicle.registrationNumber).toBe('KA23EB8759');
    });

    it('gracefully handles vehicles older than 5 years without throwing 400 error', async () => {
      const mockOldPolicy = {
        id: 'pol-old',
        policyNumber: 'POL-2018-001',
        actualPolicyNumber: '366001112619050111',
        contactId: 'cont-1',
        companyId: 'company-1',
        expiryDate: new Date('2026-11-15'),
        policyType: 'PACKAGE',
        contact: { firstName: 'Prashant', lastName: 'Mathapati', email: 'p@test.com', phone: '9740937566' },
        customer: null,
        vehicle: {
          id: 'veh-old',
          registrationNumber: 'MH31CS8604',
          category: 'PRIVATE_CAR',
          dateOfRegistration: new Date('2018-03-20'), // 8 years old
        },
        quotation: {
          sumInsured: 300000,
          ncbPercentage: 35,
          insurerName: 'United India Insurance',
          insurerId: 'ins-2',
        },
        insurerDetail: null,
        endorsements: [],
        claims: [],
      };

      prisma.policy.findFirst.mockResolvedValue(mockOldPolicy);

      const result = await controller.getRenewalQuotePrefill('pol-old', mockUser);

      expect(result.success).toBe(true);
      expect(result.prefill.policyId).toBe('pol-old');
      // R-35 FIX: Older than 5 years requires explicitly agreed IDV (no fabricated 10% reduction)
      expect(result.prefill.pricing.suggestedIdv).toBeNull();
      expect(result.prefill.pricing.depreciationPercentage).toBeNull();
      expect(result.prefill.pricing.idvBasis).toBe('REQUIRES_MUTUALLY_AGREED_IDV');
      expect(result.prefill.pricing.requiresMutuallyAgreedIdv).toBe(true);
      expect(result.prefill.warnings.some((w: string) => w.includes('older than 5 years'))).toBe(true);
    });

    it('throws NotFoundException when policy does not exist', async () => {
      prisma.policy.findFirst.mockResolvedValue(null);

      await expect(controller.getRenewalQuotePrefill('non-existent', mockUser)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('resolves customer identity from migrated contact.customer when policy.customer is null', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-mig',
        policyNumber: 'POL-MIG',
        contactId: 'cont-1',
        customerId: null,
        companyId: 'company-1',
        expiryDate: new Date('2026-12-01'),
        policyType: 'COMPREHENSIVE',
        contact: {
          id: 'cont-1',
          firstName: '',
          lastName: '',
          phone: null,
          email: null,
          customer: {
            id: 'cust-1',
            firstName: 'Ramesh',
            lastName: 'Kulkarni',
            mobile: '9900112233',
            email: 'ramesh@example.com',
            addressLine1: '101 Station Road',
            city: 'Hubballi',
            state: 'Karnataka',
            pincode: '580020',
          },
        },
        customer: null,
        vehicle: { registrationNumber: 'KA25AA1001', category: 'PRIVATE_CAR' },
        quotation: { sumInsured: 400000, ncbPercentage: 20, insurerName: 'New India' },
        insurerDetail: null,
        endorsements: [],
        claims: [],
      });

      const result = await controller.getRenewalQuotePrefill('pol-mig', mockUser);
      expect(result.prefill.customer.customerId).toBe('cust-1');
      expect(result.prefill.customer.firstName).toBe('Ramesh');
      expect(result.prefill.customer.lastName).toBe('Kulkarni');
      expect(result.prefill.customer.phone).toBe('9900112233');
      expect(result.prefill.customer.city).toBe('Hubballi');
    });
  });

  describe('getRenewalTasks & createRenewalQuote', () => {
    it('attaches canonical identity and missing-field metadata on getRenewalTasks', async () => {
      prisma.renewalTask.findMany.mockResolvedValue([
        {
          id: 'task-1',
          policyId: 'pol-1',
          status: 'PENDING',
          policy: {
            id: 'pol-1',
            policyNumber: 'POL-1',
            premiumAmount: 12000,
            expiryDate: new Date('2026-12-20'),
            contact: { firstName: 'Asha', lastName: 'Rao', phone: '9880011223' },
            customer: null,
            vehicle: { registrationNumber: 'KA01AB1234' },
            quotation: { insurerName: 'Tata AIG', ncbPercentage: 20 },
          },
        },
      ]);
      prisma.renewalTask.count.mockResolvedValue(1);

      const res = await controller.getRenewalTasks(undefined, undefined, 1, 20, mockUser);
      expect(res.items).toHaveLength(1);
      expect(res.items[0].canonical?.customerName).toBe('Asha Rao');
      expect(res.items[0].canonical?.insurerName).toBe('Tata AIG');
      expect(res.items[0].canonical?.dataQualityStatus).toBe('COMPLETE');
    });

    it('rejects createRenewalQuote when insurerName is missing instead of fabricating Direct Insurer', async () => {
      prisma.renewalTask.findFirst.mockResolvedValue({
        id: 'task-no-insurer',
        policy: {
          id: 'pol-no-insurer',
          policyNumber: 'POL-NO-INS',
          companyId: 'company-1',
          contactId: 'cont-1',
          premiumAmount: 10000,
          vehicle: { registrationNumber: 'KA01XX9999', dateOfRegistration: new Date('2024-01-01') },
          quotation: { sumInsured: 500000, basePremium: 8000, ncbPercentage: 20, insurerName: null },
          insurerDetail: null,
          endorsements: [],
          claims: [],
        },
      });

      await expect(controller.createRenewalQuote('task-no-insurer', mockUser)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('fails closed when MotorCalculationService throws instead of falling back to divergent formula', async () => {
      prisma.renewalTask.findFirst.mockResolvedValue({
        id: 'task-rating-fail',
        policy: {
          id: 'pol-saod',
          policyNumber: 'POL-SAOD',
          policyType: 'STANDALONE_OD',
          companyId: 'company-1',
          contactId: 'cont-1',
          insurerNameSnapshot: 'HDFC ERGO',
          vehicle: { registrationNumber: 'KA01AB1234', dateOfRegistration: new Date('2024-01-01') },
          quotation: { sumInsured: 500000, ncbPercentage: 20, insurerName: 'HDFC ERGO' },
          endorsements: [],
          claims: [],
        },
      });
      motorCalculationService.calculate.mockRejectedValueOnce(
        new BadRequestException('Active TP verification required for SAOD'),
      );

      await expect(controller.createRenewalQuote('task-rating-fail', mockUser)).rejects.toThrow(
        BadRequestException,
      );
      expect(renewalEngine.calculateRenewalPricing).not.toHaveBeenCalled();
      expect(numberingEngine.generateNext).not.toHaveBeenCalled();
      expect(prisma.quotation.create).not.toHaveBeenCalled();
    });

    it('persists full canonical MotorCalculationService snapshot and renewalOfPolicyId inside a transaction (R-14, R-15)', async () => {
      const canonicalCalc = {
        calculationVersion: 'motor-v4-payable-discount',
        inputs: { effectiveNcb: 25, tpTenure: 1, policyType: 'PACKAGE_COMPREHENSIVE' },
        rateConfig: { odRate: 3.127, tpAnnualRate: 3416, gstRatePercent: 18 },
        outputs: {
          basePremium: 19326,
          totalGst: 3478.68,
          totalPremium: 22804.68,
          finalPayableAmount: 22804.68,
        },
      };
      motorCalculationService.calculate.mockResolvedValueOnce(canonicalCalc);
      prisma.renewalTask.findFirst.mockResolvedValue({
        id: 'task-ok',
        policy: {
          id: 'pol-ok',
          policyNumber: 'POL-OK',
          policyType: 'PACKAGE_COMPREHENSIVE',
          vehicleCategory: 'PRIVATE_CAR',
          companyId: 'company-1',
          contactId: 'cont-1',
          insurerNameSnapshot: 'Tata AIG',
          vehicle: {
            id: 'veh-1',
            registrationNumber: 'KA01CD5678',
            category: 'PRIVATE_CAR',
            dateOfRegistration: new Date('2024-01-01'),
            categorySpecificData: { engineCapacityCcOrKw: 1197 },
          },
          quotation: { sumInsured: 500000, ncbPercentage: 20, insurerName: 'Tata AIG', insurerId: 'ins-1' },
          endorsements: [],
          claims: [],
        },
      });
      prisma.quotation.create.mockImplementation(({ data }: any) => Promise.resolve({ id: 'q-new', ...data }));

      const result = await controller.createRenewalQuote('task-ok', mockUser);
      expect(result.success).toBe(true);
      expect(result.idempotent).toBe(false);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.renewalTask.updateMany).toHaveBeenCalledWith({
        where: { id: 'task-ok', status: { in: ['PENDING', 'IN_PROGRESS'] } },
        data: { status: 'QUOTED' },
      });
      expect(motorCalculationService.calculate).toHaveBeenCalledWith(
        expect.objectContaining({
          vehicleCategory: 'PRIVATE_CAR',
          vehicleStatus: 'EXISTING',
          policyType: 'PACKAGE_COMPREHENSIVE',
          tpTenureYears: 1,
          odTenureYears: 1,
          engineCc: 1197,
          ncbPercent: 25,
        }),
      );
      expect(prisma.quotation.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            renewalOfPolicyId: 'pol-ok',
            calculationVersion: 'motor-v4-payable-discount',
            basePremium: 19326,
            gstAmount: 3478.68,
            totalPremium: 22804.68,
            ncbPercentage: 25,
            policyTenure: 1,
            calculationSnapshot: expect.objectContaining({
              calculationVersion: 'motor-v4-payable-discount',
              rateConfig: canonicalCalc.rateConfig,
              outputs: canonicalCalc.outputs,
            }),
          }),
        }),
      );
    });

    it('enforces tenant scoping before relational hydration (negative cross-tenant test, R-16)', async () => {
      prisma.renewalTask.findFirst.mockResolvedValueOnce(null);

      await expect(controller.createRenewalQuote('task-other-tenant', mockUser)).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.renewalTask.findUnique).not.toHaveBeenCalled();
      expect(prisma.renewalTask.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: expect.arrayContaining([
              { id: 'task-other-tenant' },
              { policy: { companyId: 'company-1' } },
            ]),
          },
        }),
      );
    });

    it('returns existing active renewal quotation idempotently and rejects concurrent conflict without quote (R-14)', async () => {
      const existingRenewalQuote = { id: 'q-existing', renewalOfPolicyId: 'pol-1', status: 'DRAFT' };
      prisma.renewalTask.findFirst.mockResolvedValueOnce({
        id: 'task-idem',
        policy: {
          id: 'pol-1',
          companyId: 'company-1',
          claims: [],
          endorsements: [],
        },
      });
      prisma.quotation.findFirst.mockResolvedValueOnce(existingRenewalQuote);

      const res = await controller.createRenewalQuote('task-idem', mockUser);
      expect(res).toEqual({
        success: true,
        idempotent: true,
        renewalTaskId: 'task-idem',
        quotation: existingRenewalQuote,
      });
      expect(numberingEngine.generateNext).not.toHaveBeenCalled();
      expect(prisma.quotation.create).not.toHaveBeenCalled();

      // Concurrent claim fails with count=0 and no existing quote -> ConflictException
      motorCalculationService.calculate.mockResolvedValueOnce({
        calculationVersion: 'motor-v4-payable-discount',
        inputs: { effectiveNcb: 25, tpTenure: 1 },
        rateConfig: { odRate: 3.127 },
        outputs: { basePremium: 10000, totalGst: 1800, totalPremium: 11800 },
      });
      prisma.renewalTask.findFirst.mockResolvedValueOnce({
        id: 'task-race',
        policy: {
          id: 'pol-race',
          policyNumber: 'POL-RACE',
          policyType: 'PACKAGE_COMPREHENSIVE',
          companyId: 'company-1',
          contactId: 'c-1',
          insurerNameSnapshot: 'Tata AIG',
          vehicle: { registrationNumber: 'KA01AA0001', dateOfRegistration: new Date('2024-01-01') },
          quotation: { sumInsured: 500000, ncbPercentage: 20, insurerName: 'Tata AIG' },
          endorsements: [],
          claims: [],
        },
      });
      prisma.quotation.findFirst.mockResolvedValue(null);
      prisma.renewalTask.updateMany.mockResolvedValueOnce({ count: 0 });

      await expect(controller.createRenewalQuote('task-race', mockUser)).rejects.toThrow(
        ConflictException,
      );
    });

    it('completeTask rejects unrenewed policies and succeeds only with verified issued renewal policy (R-17)', async () => {
      prisma.renewalTask.findFirst.mockResolvedValueOnce({
        id: 'task-unrenewed',
        policyId: 'pol-1',
        policy: { id: 'pol-1', renewedPolicies: [], renewals: [] },
      });

      await expect(controller.completeTask('task-unrenewed', mockUser)).rejects.toThrow(
        BadRequestException,
      );

      prisma.renewalTask.findFirst.mockResolvedValueOnce({
        id: 'task-renewed',
        policyId: 'pol-2',
        policy: {
          id: 'pol-2',
          renewedPolicies: [
            { id: 'pol-2-successor', status: 'ACTIVE', paymentStatus: 'SUCCESS', payments: [{ id: 'pay-1' }] },
          ],
          renewals: [],
        },
      });
      prisma.renewalTask.update.mockResolvedValueOnce({ id: 'task-renewed', status: 'COMPLETED' });

      const done = await controller.completeTask('task-renewed', mockUser);
      expect(done.success).toBe(true);
      expect(done.renewalPolicyId).toBe('pol-2-successor');
    });

    it('markTaskLost delegates to canonical RenewalEngineService.markRenewalLost with full metadata (R-18)', async () => {
      const dto = { reason: 'Lost To Competitor', competitorName: 'Digit', notes: 'Better OD rate' };
      const res = await controller.markTaskLost('task-lost', dto, mockUser);

      expect(renewalEngine.markRenewalLost).toHaveBeenCalledWith('task-lost', dto, mockUser);
      expect(res.competitorName).toBe('Digit');
      expect(res.notes).toBe('Better OD rate');
    });

    it('returns activeTp details for SAOD and null renewalNcb for THIRD_PARTY_ONLY in quote prefill', async () => {
      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-tp',
        policyNumber: 'POL-TP',
        contactId: 'cont-1',
        companyId: 'company-1',
        policyType: 'THIRD_PARTY_ONLY',
        expiryDate: new Date('2026-12-20'),
        activeTpInsurer: 'ICICI Lombard',
        activeTpPolicyNumber: 'TP-999',
        activeTpExpiryDate: new Date('2027-12-20'),
        contact: { firstName: 'Sita', lastName: 'K' },
        customer: null,
        vehicle: { registrationNumber: 'KA02XY1111' },
        quotation: { ncbPercentage: 20, insurerName: 'ICICI Lombard' },
        insurerDetail: null,
        endorsements: [],
        claims: [],
      });

      const res = await controller.getRenewalQuotePrefill('pol-tp', mockUser);
      expect(res.prefill.policyType).toBe('THIRD_PARTY_ONLY');
      expect(res.prefill.pricing.renewalNcb).toBeNull();
      expect(res.prefill.activeTp?.policyNumber).toBe('TP-999');
    });

    it('groups multiple offset RenewalTasks into one renewal case per policy by default (R-07)', async () => {
      const exp = new Date('2026-12-20');
      const pol = {
        id: 'pol-dup',
        policyNumber: 'POL-DUP',
        premiumAmount: 10000,
        expiryDate: exp,
        contact: { firstName: 'Meera', lastName: 'K' },
        quotation: { insurerName: 'Tata AIG', ncbPercentage: 20 },
      };
      prisma.renewalTask.findMany.mockResolvedValueOnce([
        { id: 't-7', policyId: 'pol-dup', offsetDays: 7, dueDate: exp, policy: pol },
        { id: 't-30', policyId: 'pol-dup', offsetDays: 30, dueDate: exp, policy: pol },
        { id: 't-0', policyId: 'pol-dup', offsetDays: 0, dueDate: exp, policy: pol },
      ]);

      const grouped = await controller.getRenewalTasks(undefined, undefined, 1, 20, undefined, mockUser);
      expect(grouped.items).toHaveLength(1);
      expect(grouped.meta.total).toBe(1);
      expect(grouped.meta.groupedByPolicy).toBe(true);
      expect(grouped.items[0].id).toBe('t-30');
      expect(grouped.items[0].taskCount).toBe(3);
      expect(grouped.items[0].offsets).toEqual([30, 7, 0]);
    });

    it('R-33: rejects HEALTH and LIFE policies from the Motor createRenewalQuote workflow', async () => {
      prisma.renewalTask.findFirst.mockResolvedValueOnce({
        id: 'task-health-1',
        policyId: 'pol-health-1',
        status: 'PENDING',
        policy: {
          id: 'pol-health-1',
          companyId: 'company-1',
          productType: 'HEALTH',
          quotation: { productType: 'HEALTH' },
          claims: [],
        },
      });

      await expect(
        controller.createRenewalQuote('task-health-1', mockUser),
      ).rejects.toThrow(BadRequestException);
      expect(motorCalculationService.calculate).not.toHaveBeenCalled();

      prisma.renewalTask.findFirst.mockResolvedValueOnce({
        id: 'task-life-1',
        policyId: 'pol-life-1',
        status: 'PENDING',
        policy: {
          id: 'pol-life-1',
          companyId: 'company-1',
          productType: 'LIFE',
          quotation: { productType: 'LIFE' },
          claims: [],
        },
      });

      await expect(
        controller.createRenewalQuote('task-life-1', mockUser),
      ).rejects.toThrow(BadRequestException);
      expect(motorCalculationService.calculate).not.toHaveBeenCalled();
    });

    it('R-34: excludes REJECTED claims from NCB reset in quote prefill', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-rej-claim',
        policyNumber: 'POL-REJ-1',
        companyId: 'company-1',
        productType: 'MOTOR',
        policyType: 'PACKAGE_COMPREHENSIVE',
        expiryDate: new Date('2026-12-20'),
        vehicle: {
          registrationNumber: 'KA01AB1111',
          category: 'PRIVATE_CAR',
          dateOfRegistration: new Date('2024-01-01'),
        },
        quotation: {
          sumInsured: 500000,
          ncbPercentage: 20,
          insurerName: 'ICICI Lombard',
          policyTenure: 1,
        },
        endorsements: [],
        claims: [{ id: 'cl-1', status: 'REJECTED' }],
        contact: { firstName: 'Test', lastName: 'User' },
      });

      const res = await controller.getRenewalQuotePrefill('pol-rej-claim', mockUser);
      expect(res.prefill.pricing.hasClaims).toBe(false);
      expect(res.prefill.pricing.renewalNcb).toBe(25);
    });

    it('R-35: does not default missing vehicle year to age 1 in prefill and requires explicit agreedIdv for >5yr quotes', async () => {
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-no-year',
        policyNumber: 'POL-NY-1',
        companyId: 'company-1',
        productType: 'MOTOR',
        policyType: 'PACKAGE_COMPREHENSIVE',
        expiryDate: new Date('2026-12-20'),
        vehicle: { registrationNumber: 'KA01AB2222', category: 'PRIVATE_CAR' },
        quotation: { sumInsured: 400000, ncbPercentage: 20, insurerName: 'HDFC ERGO' },
        endorsements: [],
        claims: [],
        contact: { firstName: 'Test', lastName: 'User' },
      });

      const prefillRes = await controller.getRenewalQuotePrefill('pol-no-year', mockUser);
      expect(prefillRes.prefill.pricing.suggestedIdv).toBeNull();
      expect(prefillRes.prefill.pricing.idvBasis).toBe('MISSING_VEHICLE_YEAR');

      const oldTask = {
        id: 'task-old-1',
        policyId: 'pol-old-1',
        status: 'PENDING',
        policy: {
          id: 'pol-old-1',
          policyNumber: 'POL-OLD-1',
          companyId: 'company-1',
          contactId: 'cont-1',
          productType: 'MOTOR',
          policyType: 'PACKAGE_COMPREHENSIVE',
          insurerNameSnapshot: 'HDFC ERGO',
          vehicle: {
            registrationNumber: 'KA01AB3333',
            category: 'PRIVATE_CAR',
            dateOfRegistration: new Date('2017-01-01'),
          },
          quotation: { sumInsured: 300000, ncbPercentage: 25, insurerName: 'HDFC ERGO' },
          endorsements: [],
          claims: [],
        },
      };
      prisma.renewalTask.findFirst.mockResolvedValueOnce(oldTask);
      await expect(controller.createRenewalQuote('task-old-1', mockUser)).rejects.toThrow(
        BadRequestException,
      );
      expect(motorCalculationService.calculate).not.toHaveBeenCalled();

      prisma.renewalTask.findFirst.mockResolvedValueOnce(oldTask);
      motorCalculationService.calculate.mockResolvedValueOnce({
        calculationVersion: 'motor-v4-payable-discount',
        inputs: { tpTenure: 1, effectiveNcb: 30 },
        outputs: { basePremium: 9000, totalGst: 1620, totalPremium: 10620 },
      });
      prisma.quotation.create.mockResolvedValueOnce({ id: 'q-agreed-1', quotationCode: 'REN-001' });

      const quoteRes = await controller.createRenewalQuote('task-old-1', mockUser, { agreedIdv: 250000 });
      expect(quoteRes.success).toBe(true);
      expect(motorCalculationService.calculate).toHaveBeenCalledWith(
        expect.objectContaining({ idv: 250000 }),
      );
    });

    it('R-37: preserves OD/TP expiry component dates and actual quotation tenure in quote prefill', async () => {
      const odExpiry = new Date('2026-12-15');
      const tpExpiry = new Date('2028-12-15');
      prisma.policy.findFirst.mockResolvedValueOnce({
        id: 'pol-multi-tp',
        policyNumber: 'POL-MTP-1',
        companyId: 'company-1',
        productType: 'MOTOR',
        policyType: 'PACKAGE_COMPREHENSIVE',
        odExpiryDate: odExpiry,
        tpExpiryDate: tpExpiry,
        expiryDate: tpExpiry,
        vehicle: {
          registrationNumber: 'KA01AB4444',
          category: 'PRIVATE_CAR',
          dateOfRegistration: new Date('2025-12-15'),
        },
        quotation: {
          sumInsured: 700000,
          ncbPercentage: 0,
          insurerName: 'ICICI Lombard',
          policyTenure: 3,
        },
        endorsements: [],
        claims: [],
        contact: { firstName: 'Multi', lastName: 'Year' },
      });

      const res = await controller.getRenewalQuotePrefill('pol-multi-tp', mockUser);
      expect(res.prefill.policyTenure).toBe(3);
      expect(res.prefill.expiryComponent).toBe('OD');
      expect(res.prefill.isBundledMultiYearTp).toBe(true);
      expect(res.prefill.expiryDate).toEqual(odExpiry);
      expect(res.prefill.odExpiryDate).toEqual(odExpiry);
      expect(res.prefill.tpExpiryDate).toEqual(tpExpiry);
    });
  });
});
