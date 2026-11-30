import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { PolicyStatus, QuotationStatus, PaymentStatus } from '@prisma/client';
import { IssuePolicyService } from './issue-policy.service';
import { PolicyRepository } from '../../repositories/policy.repository';
import { QuotationRepository } from '../../../quotation/repositories/quotation.repository';
import { PdfService } from '../../../quotation/engine/pdf.service';
import { PolicyDomainService } from '../../domain/policy.domain-service';
import { PrismaService } from '../../../../database/prisma.service';
import { OutboxService } from '../../../platform/outbox/outbox.service';
import { CACHE_PROVIDER_TOKEN } from '../../../platform/cache/cache.provider';
import { PosEligibilityService } from '../../../pos-partners/services/pos-eligibility.service';

describe('IssuePolicyService', () => {
  let service: IssuePolicyService;
  let quotationRepo: jest.Mocked<any>;
  let policyRepo: jest.Mocked<any>;
  let outboxService: jest.Mocked<any>;
  let posEligibilityService: jest.Mocked<any>;

  const mockQuotation = {
    id: 'quote-123',
    quotationCode: 'QUO-2026-0001',
    status: QuotationStatus.APPROVED,
    insurerName: 'HDFC ERGO General Insurance',
    totalPremium: 15000,
    sumInsured: 500000,
    basePremium: 12711.86,
    gstAmount: 2288.14,
    contactId: 'contact-123',
    chassisNumber: 'MAT1234567890ABCD',
    engineNumber: 'ENG9876543210',
    registrationNumber: 'MH02CB1234',
    policyStartDate: new Date(),
    policyEndDate: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
    expiryDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  };

  const mockCreatedPolicy = {
    id: 'pol-123',
    policyNumber: 'POL-2026-000001',
    status: PolicyStatus.ACTIVE,
    contactId: 'contact-123',
    effectiveDate: new Date(),
    expiryDate: mockQuotation.expiryDate,
    premiumAmount: 15000,
  };

  beforeEach(async () => {
    quotationRepo = {
      findById: jest.fn().mockResolvedValue(mockQuotation),
      update: jest.fn().mockResolvedValue({}),
    };

    policyRepo = {
      generatePolicyNumber: jest.fn().mockResolvedValue('POL-2026-000001'),
      create: jest.fn().mockResolvedValue(mockCreatedPolicy),
      addDocument: jest.fn().mockResolvedValue({}),
      addHistoryEntry: jest.fn().mockResolvedValue({}),
      findDetail: jest.fn().mockResolvedValue(mockCreatedPolicy),
    };

    outboxService = {
      recordEvent: jest.fn().mockResolvedValue({ id: 'evt-1' }),
    };

    const mockPrisma = {
      policy: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      contact: {
        update: jest.fn().mockResolvedValue({}),
      },
      motorPaymentRecord: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pay-1',
          quotationId: 'quote-123',
          amount: 15000,
          referenceNumber: 'TXN-1',
          status: 'PAID',
        }),
      },
      $transaction: jest.fn(async (cb) => {
        const tx = {
          policy: { findUnique: jest.fn().mockResolvedValue(null) },
          outboxEvent: { create: jest.fn() },
          insurerPolicyDetail: { create: jest.fn() },
          renewalTask: { create: jest.fn().mockResolvedValue({}) },
          renewalJob: {
            create: jest.fn().mockResolvedValue({}),
            createMany: jest.fn().mockResolvedValue({ count: 6 }),
          },
          lead: { update: jest.fn().mockResolvedValue({}) },
          quotation: { update: jest.fn().mockResolvedValue({}) },
          document: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
          healthQuotationDocument: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        return cb(tx);
      }),
    };

    posEligibilityService = {
      assertEligibleForIssuance: jest.fn().mockResolvedValue({
        eligible: true,
        partner: { id: 'pos-123', posCode: 'POS-001', name: 'Test POSP' },
        mapping: { id: 'map-123', insurerPartnerCode: 'IPC-01', insurerPospId: 'IPP-01' },
        insurer: { id: 'ins-123', code: 'HDFC', name: 'HDFC ERGO' },
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IssuePolicyService,
        { provide: PolicyRepository, useValue: policyRepo },
        { provide: QuotationRepository, useValue: quotationRepo },
        { provide: PosEligibilityService, useValue: posEligibilityService },
        {
          provide: PdfService,
          useValue: {
            generateDocumentPdf: jest.fn().mockResolvedValue({
              fileKey: 'key',
              fileName: 'doc.pdf',
              fileSize: 1024,
              hash: 'mock-sha256',
            }),
          },
        },
        { provide: PolicyDomainService, useValue: {} },
        { provide: PrismaService, useValue: mockPrisma },
        { provide: OutboxService, useValue: outboxService },
        {
          provide: require('../queries/back-office-queue.service')
            .BackOfficeQueueService,
          useValue: {
            validateIssuanceGates: jest
              .fn()
              .mockResolvedValue({ allowed: true }),
          },
        },
        {
          provide: CACHE_PROVIDER_TOKEN,
          useValue: { get: jest.fn(), set: jest.fn() },
        },
      ],
    }).compile();

    service = module.get<IssuePolicyService>(IssuePolicyService);
  });

  it('should throw BadRequestException if quotationId is missing', async () => {
    await expect(service.execute({} as any, 'user-1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('should throw NotFoundException if quotation is not found', async () => {
    quotationRepo.findById.mockResolvedValueOnce(null);
    await expect(
      service.execute({ quotationId: 'quote-404' } as any, 'user-1'),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects cross-tenant issuance before applying supplied KYC changes', async () => {
    quotationRepo.findById.mockResolvedValueOnce({
      ...mockQuotation,
      companyId: 'company-foreign',
    });

    await expect(
      service.execute(
        {
          quotationId: 'quote-123',
          customerPan: 'ABCDE1234F',
        } as any,
        'user-1',
        { userId: 'user-1', companyId: 'company-own', role: 'BACK_OFFICE' } as any,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect((service as any).prisma.contact.update).not.toHaveBeenCalled();
    expect((service as any).backOfficeQueueService.validateIssuanceGates).not.toHaveBeenCalled();
  });

  it('should throw BadRequestException if quotation is in DRAFT status', async () => {
    quotationRepo.findById.mockResolvedValueOnce({
      ...mockQuotation,
      status: QuotationStatus.DRAFT,
    });
    await expect(
      service.execute({ quotationId: 'quote-123' } as any, 'user-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('should throw BadRequestException on payment mismatch', async () => {
    (service as any).prisma.motorPaymentRecord.findUnique.mockResolvedValueOnce(
      {
        id: 'pay-1',
        quotationId: 'quote-123',
        amount: 10000,
        referenceNumber: 'TXN-1',
        status: 'PAID',
      },
    );
    await expect(
      service.execute(
        {
          quotationId: 'quote-123',
          payment: {
            amount: 10000,
            transactionId: 'TXN-1',
            paymentMethod: 'UPI',
          },
        } as any,
        'user-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('should issue policy, create outbox event, and return mapped policy response', async () => {
    const result = await service.execute(
      {
        quotationId: 'quote-123',
        payment: {
          amount: 15000,
          transactionId: 'TXN-1',
          paymentMethod: 'UPI',
        },
        insurerPolicyNumber: 'INS-POL-999',
        insurerQuoteId: 'INS-Q-888',
        nominees: [
          {
            firstName: 'Ayesha',
            lastName: 'Khan',
            relation: 'SPOUSE',
            percentage: 100,
          },
        ],
      },
      'user-1',
    );

    expect(policyRepo.generatePolicyNumber).toHaveBeenCalled();
    expect(policyRepo.create).toHaveBeenCalled();
    expect(quotationRepo.update).toHaveBeenCalledWith(
      'quote-123',
      { status: QuotationStatus.CONVERTED_TO_POLICY },
      expect.anything(),
    );
    expect(outboxService.recordEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        aggregateType: 'POLICY',
        eventType: 'POLICY_ISSUED',
      }),
    );
    expect(result).toBeDefined();
    expect(result.policyNumber).toBe('POL-2026-000001');
  });

  it('should use provided manual actualPolicyNumber as policyNumber instead of auto-generating one', async () => {
    policyRepo.create.mockImplementationOnce(async (data: any) => ({
      ...mockCreatedPolicy,
      policyNumber: data.policyNumber,
      actualPolicyNumber: data.actualPolicyNumber,
    }));
    policyRepo.findDetail.mockImplementationOnce(async () => ({
      ...mockCreatedPolicy,
      policyNumber: 'LIFE-V',
      actualPolicyNumber: 'LIFE-V',
    }));

    const result = await service.execute(
      {
        quotationId: 'quote-123',
        actualPolicyNumber: 'LIFE-V',
        payment: {
          amount: 15000,
          transactionId: 'TXN-1',
          paymentMethod: 'UPI',
        },
        nominees: [
          {
            firstName: 'Ayesha',
            lastName: 'Khan',
            relation: 'SPOUSE',
            percentage: 100,
          },
        ],
      },
      'user-1',
    );

    expect(policyRepo.generatePolicyNumber).not.toHaveBeenCalled();
    expect(policyRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        policyNumber: 'LIFE-V',
        actualPolicyNumber: 'LIFE-V',
      }),
      expect.anything(),
    );
    expect(result.policyNumber).toBe('LIFE-V');
  });

  it('should issue policy with POS partner attribution connecting posPartner as nested relation', async () => {
    const result = await service.execute(
      {
        quotationId: 'quote-123',
        payment: {
          amount: 15000,
          transactionId: 'TXN-1',
          paymentMethod: 'UPI',
        },
        nominees: [
          {
            firstName: 'Ayesha',
            lastName: 'Khan',
            relation: 'SPOUSE',
            percentage: 100,
          },
        ],
        posPartnerId: 'pos-123',
      },
      'user-1',
    );

    expect(posEligibilityService.assertEligibleForIssuance).toHaveBeenCalledWith({
      posPartnerId: 'pos-123',
      companyId: undefined,
      policyInsurerName: 'HDFC ERGO General Insurance',
      productType: 'HEALTH',
    });
    expect(policyRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        posPartner: { connect: { id: 'pos-123' } },
        distributionChannel: 'POS',
        posCodeSnapshot: 'POS-001',
        posNameSnapshot: 'Test POSP',
      }),
      expect.anything(),
    );
    expect(result).toBeDefined();
    expect(result.policyNumber).toBe('POL-2026-000001');
  });
});
