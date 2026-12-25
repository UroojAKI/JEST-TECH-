import { Test, TestingModule } from '@nestjs/testing';
import { QuotationCompletionService } from './quotation-completion.service';
import { PrismaService } from '../../../../database/prisma.service';
import { MotorWorkflowState, QuotationStatus } from '@prisma/client';

describe('QuotationCompletionService', () => {
  let service: QuotationCompletionService;
  let prisma: PrismaService;

  const mockPrisma = {
    quotation: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    contact: {
      update: jest.fn(),
    },
    customer: {
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    vehicle: {
      update: jest.fn(),
      create: jest.fn(),
      count: jest.fn(),
    },
    motorPreviousPolicy: {
      upsert: jest.fn(),
      deleteMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        QuotationCompletionService,
        {
          provide: PrismaService,
          useValue: mockPrisma,
        },
      ],
    }).compile();

    service = module.get<QuotationCompletionService>(QuotationCompletionService);
    prisma = module.get<PrismaService>(PrismaService);
  });

  describe('evaluateQuotationCompletion', () => {
    const baseQuotation = {
      id: 'quote-1',
      quotationCode: 'Q-2026-001',
      title: 'Motor Insurance',
      policyType: 'PACKAGE',
      sumInsured: 500000,
      totalPremium: 15000,
      status: QuotationStatus.DRAFT,
      workflowState: MotorWorkflowState.READY_FOR_PROPOSAL,
      registrationNumber: 'MH02CB1234',
      contact: {
        firstName: 'Rahul',
        lastName: 'Sharma',
        phone: '9876543210',
        email: 'rahul@example.com',
        dateOfBirth: new Date('1990-01-01'),
        panNumber: 'ABCDE1234F',
      },
      vehicle: {
        make: 'Hyundai',
        model: 'Creta',
        status: 'EXISTING',
        registrationNumber: 'MH02CB1234',
        engineNumber: 'ENG123456',
        chassisNumber: 'CHS12345678901234',
        dateOfRegistration: new Date('2021-05-10'),
      },
      motorPreviousPolicy: {
        previousPolicyNumber: 'POL-9999',
        previousInsurerName: 'HDFC ERGO',
        previousPolicyExpiryDate: new Date('2026-08-01'),
      },
      motorInspection: null,
      motorPaymentRecord: { status: 'PAID' },
      documents: [],
    };

    it('evaluates vehicle technical details with correct dateOfRegistration field', () => {
      const result = service.evaluateQuotationCompletion(baseQuotation);
      const vehicleSection = result.sections.find((s) => s.section === 'vehicle');

      expect(vehicleSection).toBeDefined();
      expect(vehicleSection!.complete).toBe(true);
      expect(vehicleSection!.completedCount).toBe(5);
      expect(vehicleSection!.missing).toHaveLength(0);
    });

    it('flags makeModel as missing when vehicle make/model are empty, rejecting title fallback', () => {
      const quoteNoMake = {
        ...baseQuotation,
        title: 'Custom Motor Title For Customer',
        vehicle: {
          ...baseQuotation.vehicle,
          make: null,
          model: null,
        },
      };

      const result = service.evaluateQuotationCompletion(quoteNoMake);
      const vehicleSection = result.sections.find((s) => s.section === 'vehicle');

      expect(vehicleSection!.complete).toBe(false);
      expect(vehicleSection!.missing.some((m) => m.field === 'makeModel')).toBe(true);
    });

    it('accepts vehicle makeModel string when individual make and model columns are null', () => {
      const quoteWithMakeModel = {
        ...baseQuotation,
        vehicle: {
          ...baseQuotation.vehicle,
          make: null,
          model: null,
          makeModel: 'Maruti Suzuki Swift VXI',
        },
      };

      const result = service.evaluateQuotationCompletion(quoteWithMakeModel);
      const vehicleSection = result.sections.find((s) => s.section === 'vehicle');

      expect(vehicleSection!.missing.some((m) => m.field === 'makeModel')).toBe(false);
    });

    it('suppresses previous insurance section when vehicle status is NEW', () => {
      const newVehicleQuote = {
        ...baseQuotation,
        vehicle: {
          ...baseQuotation.vehicle,
          status: 'NEW',
          registrationNumber: 'NEW',
        },
        motorMetadata: {
          vehicleDetails: { vehicleStatus: 'NEW' },
        },
        motorPreviousPolicy: null,
      };

      const result = service.evaluateQuotationCompletion(newVehicleQuote);
      const prevSection = result.sections.find((s) => s.section === 'previousInsurance');

      expect(prevSection).toBeUndefined();
    });

    it('suppresses previous insurance section when previousPolicyType is NOT_AVAILABLE', () => {
      const notAvailableQuote = {
        ...baseQuotation,
        motorMetadata: {
          vehicleDetails: { vehicleStatus: 'EXISTING' },
          previousPolicyDetails: { previousPolicyType: 'NOT_AVAILABLE' },
        },
        motorPreviousPolicy: null,
      };

      const result = service.evaluateQuotationCompletion(notAvailableQuote);
      const prevSection = result.sections.find((s) => s.section === 'previousInsurance');

      expect(prevSection).toBeUndefined();
    });

    it('includes and verifies previous insurance section for existing vehicle with available policy', () => {
      const result = service.evaluateQuotationCompletion(baseQuotation);
      const prevSection = result.sections.find((s) => s.section === 'previousInsurance');

      expect(prevSection).toBeDefined();
      expect(prevSection!.complete).toBe(true);
      expect(prevSection!.applicableCount).toBe(3);
      expect(prevSection!.completedCount).toBe(3);
    });
  });

  describe('updateDetails', () => {
    it('symmetrically deletes motorPreviousPolicy and clears metadata when updating to NOT_AVAILABLE', async () => {
      const quotation = {
        id: 'quote-1',
        quotationCode: 'Q-2026-001',
        companyId: 'comp-1',
        contactId: 'con-1',
        vehicleId: 'veh-1',
        title: 'Motor Quote',
        policyType: 'PACKAGE',
        sumInsured: 500000,
        totalPremium: 12000,
        status: QuotationStatus.DRAFT,
        workflowState: MotorWorkflowState.READY_FOR_PROPOSAL,
        motorMetadata: {
          previousPolicyDetails: { previousPolicyNumber: 'OLD-123' },
        },
        contact: { firstName: 'Test', lastName: 'User', phone: '9999999999' },
        vehicle: { make: 'Maruti', model: 'Swift', registrationNumber: 'MH01AB1234', dateOfRegistration: new Date() },
        motorPreviousPolicy: { previousPolicyNumber: 'OLD-123' },
        motorInspection: null,
        motorPaymentRecord: { status: 'PAID' },
        documents: [],
      };

      mockPrisma.quotation.findUnique.mockResolvedValue(quotation);
      mockPrisma.quotation.findFirst.mockResolvedValue({
        ...quotation,
        motorPreviousPolicy: null,
        motorMetadata: {
          previousPolicyDetails: { previousPolicyType: 'NOT_AVAILABLE' },
        },
      });
      mockPrisma.motorPreviousPolicy.deleteMany.mockResolvedValue({ count: 1 });
      mockPrisma.quotation.update.mockResolvedValue({});

      const result = await service.updateDetails('quote-1', {
        previousPolicyType: 'NOT_AVAILABLE',
      });

      expect(mockPrisma.motorPreviousPolicy.deleteMany).toHaveBeenCalledWith({
        where: { quotationId: 'quote-1' },
      });
      expect(mockPrisma.quotation.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'quote-1' },
          data: expect.objectContaining({
            motorMetadata: expect.objectContaining({
              previousPolicyDetails: expect.objectContaining({
                previousPolicyType: 'NOT_AVAILABLE',
              }),
            }),
          }),
        }),
      );
    });

    it('updates the customer mobile number when completing missing quotation information', async () => {
      const quotation = {
        id: 'quote-phone',
        quotationCode: 'Q-2026-PHONE',
        companyId: 'comp-1',
        contactId: 'con-phone',
        vehicleId: 'veh-phone',
        policyType: 'PACKAGE',
        sumInsured: 400000,
        totalPremium: 10000,
        status: QuotationStatus.DRAFT,
        workflowState: MotorWorkflowState.READY_FOR_PROPOSAL,
        motorMetadata: {},
        contact: { firstName: 'Test', lastName: 'User', phone: null, email: 'test@example.com' },
        vehicle: { make: 'Maruti', model: 'Swift', registrationNumber: 'MH01AB1234', engineNumber: 'ENG1', chassisNumber: 'CHS1', dateOfRegistration: new Date() },
        motorPreviousPolicy: null,
        motorInspection: null,
        motorPaymentRecord: { status: 'PAID' },
        documents: [],
      };

      mockPrisma.quotation.findUnique.mockResolvedValue(quotation);
      mockPrisma.quotation.findFirst.mockResolvedValue(quotation);
      mockPrisma.contact.update.mockResolvedValue({});

      await service.updateDetails('quote-phone', { phone: '9876543210' }, { companyId: 'comp-1' } as any);

      expect(mockPrisma.contact.update).toHaveBeenCalledWith({
        where: { id: 'con-phone' },
        data: { phone: '9876543210' },
      });
    });

    it('updates vehicle make, model and makeModel when makeModel is passed in updateDetails', async () => {
      const quotation = {
        id: 'quote-2',
        quotationCode: 'Q-2026-002',
        companyId: 'comp-1',
        contactId: 'con-1',
        vehicleId: 'veh-2',
        title: 'Motor Quote',
        policyType: 'PACKAGE',
        sumInsured: 400000,
        totalPremium: 10000,
        status: QuotationStatus.DRAFT,
        workflowState: MotorWorkflowState.READY_FOR_PROPOSAL,
        motorMetadata: {},
        contact: { firstName: 'Test', lastName: 'User', phone: '9999999999' },
        vehicle: { id: 'veh-2', makeModel: null, make: null, model: null, registrationNumber: 'MH01AB1234', dateOfRegistration: new Date() },
        motorPreviousPolicy: null,
        motorInspection: null,
        motorPaymentRecord: { status: 'PAID' },
        documents: [],
      };

      mockPrisma.quotation.findUnique.mockResolvedValue(quotation);
      mockPrisma.quotation.findFirst.mockResolvedValue({
        ...quotation,
        vehicle: {
          ...quotation.vehicle,
          makeModel: 'Maruti Suzuki Swift VXI',
          make: 'Maruti',
          model: 'Suzuki Swift VXI',
        },
      });
      mockPrisma.vehicle.update.mockResolvedValue({});
      mockPrisma.quotation.update.mockResolvedValue({});

      await service.updateDetails('quote-2', {
        makeModel: 'Maruti Suzuki Swift VXI',
      });

      expect(mockPrisma.vehicle.update).toHaveBeenCalledWith({
        where: { id: 'veh-2' },
        data: expect.objectContaining({
          makeModel: 'Maruti Suzuki Swift VXI',
          make: 'Maruti',
          model: 'Suzuki Swift VXI',
        }),
      });
    });

    it('updates Contact with email/DOB only, syncs address/pincode to Customer and proposerDetails, and never sends address/pincode to prisma.contact.update', async () => {
      const quotation = {
        id: 'quote-addr-1',
        quotationCode: 'QT-2026-11-000044',
        companyId: 'comp-1',
        contactId: 'c20a5800-dbf5-4b83-a5e3-76ab0343d927',
        vehicleId: null,
        title: 'Motor Quote',
        policyType: 'TP_ONLY',
        sumInsured: 0,
        totalPremium: 2094,
        status: QuotationStatus.DRAFT,
        workflowState: MotorWorkflowState.READY_FOR_PROPOSAL,
        motorMetadata: {},
        contact: {
          id: 'c20a5800-dbf5-4b83-a5e3-76ab0343d927',
          firstName: 'Vinit',
          lastName: 'K',
          phone: '9999999999',
          customer: {
            id: 'cust-1',
            addressLine1: null,
            pincode: null,
          },
        },
        vehicle: {
          make: 'Bajaj',
          model: 'Pulsar',
          registrationNumber: 'KA22AB1234',
          engineNumber: 'ENG1',
          chassisNumber: 'CHS1',
          dateOfRegistration: new Date(),
        },
        motorPreviousPolicy: null,
        motorInspection: null,
        motorPaymentRecord: { status: 'PAID' },
        documents: [],
      };

      mockPrisma.quotation.findUnique.mockResolvedValue(quotation);
      mockPrisma.quotation.findFirst.mockResolvedValue({
        ...quotation,
        contact: {
          ...quotation.contact,
          email: 'test@gmail.com',
          dateOfBirth: new Date('2001-01-01T00:00:00.000Z'),
          customer: {
            id: 'cust-1',
            addressLine1: 'Belagavi',
            pincode: '590001',
            city: 'Belagavi',
            state: 'Karnataka',
          },
        },
        motorMetadata: {
          proposerDetails: {
            address: 'Belagavi',
            communicationAddress: 'Belagavi',
            pincode: '590001',
            city: 'Belagavi',
            state: 'Karnataka',
          },
        },
      });
      mockPrisma.contact.update.mockResolvedValue({});
      mockPrisma.customer.update.mockResolvedValue({});
      mockPrisma.quotation.update.mockResolvedValue({});

      const completion = await service.updateDetails('quote-addr-1', {
        email: 'test@gmail.com',
        dateOfBirth: '2001-01-01',
        address: 'Belagavi',
        pincode: '590001',
        city: 'Belagavi',
        state: 'Karnataka',
        panNumber: 'XXXXX1234F',
      });

      const contactUpdateCall = mockPrisma.contact.update.mock.calls[0][0];
      expect(contactUpdateCall.where).toEqual({
        id: 'c20a5800-dbf5-4b83-a5e3-76ab0343d927',
      });
      expect(contactUpdateCall.data).toEqual({
        email: 'test@gmail.com',
        dateOfBirth: new Date('2001-01-01T00:00:00.000Z'),
      });
      expect(contactUpdateCall.data).not.toHaveProperty('address');
      expect(contactUpdateCall.data).not.toHaveProperty('pincode');
      expect(contactUpdateCall.data).not.toHaveProperty('panNumber');

      expect(mockPrisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'cust-1' },
        data: {
          addressLine1: 'Belagavi',
          city: 'Belagavi',
          state: 'Karnataka',
          pincode: '590001',
        },
      });

      expect(mockPrisma.quotation.update).toHaveBeenCalledWith({
        where: { id: 'quote-addr-1' },
        data: {
          motorMetadata: expect.objectContaining({
            proposerDetails: expect.objectContaining({
              address: 'Belagavi',
              communicationAddress: 'Belagavi',
              pincode: '590001',
              city: 'Belagavi',
              state: 'Karnataka',
            }),
          }),
        },
      });

      const coverageSection = completion.sections.find(
        (s) => s.section === 'coverage',
      );
      expect(coverageSection!.complete).toBe(true);
      expect(coverageSection!.missing).toHaveLength(0);
    });

    it('updates Contact phone, Customer mobile, and proposerDetails.mobileNumber in updateDetails', async () => {
      const quotation = {
        id: 'quote-phone-1',
        quotationCode: 'QT-2026-11-000049',
        companyId: 'comp-1',
        contactId: 'contact-phone-1',
        vehicleId: null,
        title: 'Motor Quote',
        policyType: 'PACKAGE',
        sumInsured: 50000,
        totalPremium: 2174.74,
        status: QuotationStatus.DRAFT,
        workflowState: MotorWorkflowState.READY_FOR_PROPOSAL,
        motorMetadata: {
          proposerDetails: {
            customerName: 'test test',
            mobileNumber: '',
          },
        },
        contact: {
          id: 'contact-phone-1',
          firstName: 'test',
          lastName: 'test',
          phone: null,
          email: null,
          customer: {
            id: 'cust-phone-1',
            mobile: '',
          },
        },
        vehicle: null,
        motorPreviousPolicy: null,
        motorInspection: null,
        motorPaymentRecord: null,
        documents: [],
      };

      mockPrisma.quotation.findUnique.mockResolvedValue(quotation);
      mockPrisma.quotation.findFirst.mockResolvedValue({
        ...quotation,
        contact: {
          ...quotation.contact,
          phone: '9876543210',
        },
      });
      mockPrisma.contact.update.mockResolvedValue({});
      mockPrisma.customer.update.mockResolvedValue({});
      mockPrisma.quotation.update.mockResolvedValue({});

      const completion = await service.updateDetails('quote-phone-1', {
        phone: '9876543210',
      });

      expect(mockPrisma.contact.update).toHaveBeenCalledWith({
        where: { id: 'contact-phone-1' },
        data: { phone: '9876543210' },
      });
      expect(mockPrisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'cust-phone-1' },
        data: { mobile: '9876543210' },
      });
      expect(mockPrisma.quotation.update).toHaveBeenCalledWith({
        where: { id: 'quote-phone-1' },
        data: {
          motorMetadata: expect.objectContaining({
            proposerDetails: expect.objectContaining({
              mobileNumber: '9876543210',
            }),
          }),
        },
      });
      expect(completion.canApprove).toBe(true);
    });
  });
});
