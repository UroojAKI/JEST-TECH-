import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { QuotationStatus, RoleType, UserStatus } from '@prisma/client';
import { ROLES_KEY } from '../../auth/decorators/roles.decorator';

import { QuotationController } from '../controllers/quotation.controller';
import { GenerateQuotationService } from '../services/commands/generate-quotation.service';
import { ApproveQuotationService } from '../services/commands/approve-quotation.service';
import { RejectQuotationService } from '../services/commands/reject-quotation.service';
import { ConvertQuotationService } from '../services/commands/convert-quotation.service';
import { AcceptQuotationService } from '../services/commands/accept-quotation.service';
import { CreateQuotationVersionService } from '../services/commands/create-quotation-version.service';
import { GetQuotationService } from '../services/queries/get-quotation.service';
import { CompareQuotationService } from '../services/queries/compare-quotation.service';
import { GetQuotationHistoryService } from '../services/queries/get-quotation-history.service';
import { ComparisonService } from '../engine/comparison.service';
import { PrismaService } from '../../../database/prisma.service';
import { MotorCalculationService } from '../../motor/services/motor-calculation.service';
import { CreateQuotationDto } from '../dto/create-quotation.dto';
import { RequestUser } from '../../auth/decorators/current-user.decorator';

describe('QuotationController', () => {
  let controller: QuotationController;
  let generateService: GenerateQuotationService;
  let approveService: ApproveQuotationService;
  let rejectService: RejectQuotationService;
  let convertService: ConvertQuotationService;
  let getService: GetQuotationService;
  let compareService: CompareQuotationService;
  let historyService: GetQuotationHistoryService;
  let completionService: any;

  const mockUser: RequestUser = {
    id: 'user-1',
    userId: 'user-1',
    email: 'test@example.com',
    role: RoleType.AGENT,
    firstName: 'Agent',
    lastName: 'One',
    organizationId: 'org-1',
    companyId: 'org-1',
    roles: [RoleType.AGENT],
    permissions: ['QUOTATIONS_READ', 'QUOTATIONS_WRITE'],
    workspaces: ['SALES'],
    status: UserStatus.ACTIVE,
  };

  const mockQuotationResponse = {
    id: 'quote-123',
    quotationCode: 'QT-000001',
    title: 'Test Quote',
    status: QuotationStatus.DRAFT,
    leadId: null,
    contactId: 'contact-123',
    accountId: null,
    insurerId: 'insurer-1',
    insurerName: 'HDFC ERGO General Insurance',
    productType: 'MOTOR',
    motorMetadata: {
      customerAcceptance: {
        evidenceMethod: 'EMAIL',
        evidenceReference: 'MSG-12345',
        timestamp: new Date().toISOString(),
      },
    },
    sumInsured: 500000,
    basePremium: 10000,
    gstAmount: 1800,
    totalPremium: 11800,
    ncbPercentage: 0,
    discountAmount: 0,
    expiryDate: new Date(),
    createdById: 'user-123',
    updatedById: 'user-123',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [QuotationController],
      providers: [
        {
          provide: GenerateQuotationService,
          useValue: {
            execute: jest.fn().mockResolvedValue(mockQuotationResponse),
          },
        },
        {
          provide: ApproveQuotationService,
          useValue: {
            execute: jest.fn().mockResolvedValue({
              ...mockQuotationResponse,
              status: QuotationStatus.APPROVED,
            }),
          },
        },
        {
          provide: RejectQuotationService,
          useValue: {
            execute: jest.fn().mockResolvedValue({
              ...mockQuotationResponse,
              status: QuotationStatus.REJECTED,
            }),
          },
        },
        {
          provide: ConvertQuotationService,
          useValue: {
            execute: jest
              .fn()
              .mockResolvedValue({ message: 'Success', policyStub: {} }),
          },
        },
        {
          provide: AcceptQuotationService,
          useValue: {
            execute: jest.fn().mockResolvedValue({
              ...mockQuotationResponse,
              status: QuotationStatus.APPROVED,
            }),
          },
        },
        {
          provide: CreateQuotationVersionService,
          useValue: {
            execute: jest.fn().mockResolvedValue({}),
          },
        },
        {
          provide: GetQuotationService,
          useValue: {
            executeOne: jest.fn().mockResolvedValue(mockQuotationResponse),
            executeAll: jest.fn().mockResolvedValue([mockQuotationResponse]),
          },
        },
        {
          provide: CompareQuotationService,
          useValue: {
            execute: jest
              .fn()
              .mockResolvedValue({ comparisonCode: 'COMP-123', items: [] }),
          },
        },
        {
          provide: GetQuotationHistoryService,
          useValue: { execute: jest.fn().mockResolvedValue([]) },
        },
        {
          provide: ComparisonService,
          useValue: { compare: jest.fn().mockReturnValue([]) },
        },
        {
          provide: PrismaService,
          useValue: {
            insurer: {
              findFirst: jest.fn().mockResolvedValue({ id: 'insurer-1', isActive: true }),
            },
            motorQuotationCase: {
              updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            quotation: {
              findMany: jest.fn().mockResolvedValue([mockQuotationResponse]),
              findFirst: jest.fn().mockResolvedValue({
                ...mockQuotationResponse,
                insurerId: 'insurer-1',
                insurerName: 'HDFC ERGO General Insurance',
                motorMetadata: {
                  customerAcceptance: {
                    evidenceMethod: 'EMAIL',
                    timestamp: '2026-11-12T00:00:00.000Z',
                  },
                },
                companyId: 'org-1',
                deletedAt: null,
                case: { id: 'case-1', selectedQuoteId: 'quote-123' },
                healthCase: null,
              }),
              count: jest.fn().mockResolvedValue(1),
            },
            $transaction: jest.fn(async (cb: any) =>
              cb({
                quotation: {
                  updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                  findFirst: jest.fn().mockResolvedValue({
                    id: 'quote-123',
                    quotationCode: 'QT-000001',
                    backOfficeSubmittedAt: new Date(),
                    backOfficeSubmittedById: 'bo-1',
                  }),
                },
                quotationHistory: {
                  create: jest.fn().mockResolvedValue({ id: 'hist-1' }),
                },
              }),
            ),
          },
        },
        {
          provide: MotorCalculationService,
          useValue: { calculatePremium: jest.fn().mockReturnValue({}) },
        },
        {
          provide: require('../../contacts/services/contacts.service')
            .ContactsService,
          useValue: { create: jest.fn().mockResolvedValue({ id: 'cont-1' }) },
        },
        {
          provide:
            require('../../administration/services/numbering-engine/numbering-engine.service')
              .NumberingEngineService,
          useValue: { generateNext: jest.fn().mockResolvedValue('QTN-0001') },
        },
        {
          provide: require('../services/queries/quotation-completion.service')
            .QuotationCompletionService,
          useValue: {
            calculateCompletionStatus: jest.fn().mockReturnValue({}),
            getCompletion: jest.fn().mockResolvedValue({ canApprove: true }),
          },
        },
      ],
    }).compile();

    controller = module.get<QuotationController>(QuotationController);
    generateService = module.get<GenerateQuotationService>(
      GenerateQuotationService,
    );
    approveService = module.get<ApproveQuotationService>(
      ApproveQuotationService,
    );
    rejectService = module.get<RejectQuotationService>(RejectQuotationService);
    convertService = module.get<ConvertQuotationService>(
      ConvertQuotationService,
    );
    getService = module.get<GetQuotationService>(GetQuotationService);
    compareService = module.get<CompareQuotationService>(
      CompareQuotationService,
    );
    historyService = module.get<GetQuotationHistoryService>(
      GetQuotationHistoryService,
    );
    completionService = module.get(
      require('../services/queries/quotation-completion.service')
        .QuotationCompletionService,
    );
  });

  // 1. Happy Path
  describe('Happy Path', () => {
    it('should generate a quotation', async () => {
      const dto = new CreateQuotationDto();
      dto.title = 'Test Quote';
      dto.contactId = 'contact-123';
      dto.insurerName = 'Partner Insurer';
      dto.productType = 'MOTOR';
      dto.sumInsured = 500000;
      dto.expiryDate = new Date().toISOString();

      const result = await controller.create(dto, mockUser);
      expect(result).toEqual(mockQuotationResponse);
      expect(generateService.execute).toHaveBeenCalledWith(
        dto,
        mockUser.id,
        mockUser,
      );
    });

    it('should find one quotation', async () => {
      const result = await controller.findOne('quote-123', mockUser);
      expect(result).toEqual(mockQuotationResponse);
      expect(getService.executeOne).toHaveBeenCalledWith('quote-123', mockUser);
    });

    it('should approve a quotation', async () => {
      const result = await controller.approve(
        'quote-123',
        'Approving quote',
        mockUser,
      );
      expect(result.status).toEqual(QuotationStatus.APPROVED);
      expect(approveService.execute).toHaveBeenCalledWith(
        'quote-123',
        'Approving quote',
        mockUser.id,
        mockUser.role,
      );
    });
  });

  // 2. Validation Failure
  describe('Validation Failure', () => {
    it('should throw BadRequestException for missing required parameters', async () => {
      jest
        .spyOn(generateService, 'execute')
        .mockRejectedValueOnce(new BadRequestException('Validation failed'));
      const invalidDto = new CreateQuotationDto();

      await expect(controller.create(invalidDto, mockUser)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  // 3. Unauthorized
  describe('Unauthorized', () => {
    it('should throw UnauthorizedException when credentials are invalid', async () => {
      jest
        .spyOn(getService, 'executeOne')
        .mockRejectedValueOnce(
          new UnauthorizedException('Unauthorized access'),
        );

      await expect(controller.findOne('quote-123', mockUser)).rejects.toThrow(
        UnauthorizedException,
      );
    });
  });

  // 4. Forbidden
  describe('Forbidden', () => {
    it('should throw ForbiddenException when user role lacks permissions', async () => {
      jest
        .spyOn(approveService, 'execute')
        .mockRejectedValueOnce(new ForbiddenException('Access denied'));

      await expect(
        controller.approve('quote-123', 'Comments', mockUser),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  // 5. Not Found
  describe('Not Found', () => {
    it('should throw NotFoundException when quotation does not exist', async () => {
      jest
        .spyOn(getService, 'executeOne')
        .mockRejectedValueOnce(new NotFoundException('Quotation not found'));

      await expect(
        controller.findOne('quote-nonexistent', mockUser),
      ).rejects.toThrow(NotFoundException);
    });
  });

  // 6. Conflict
  describe('Conflict', () => {
    it('should throw ConflictException for transition conflicts', async () => {
      jest
        .spyOn(approveService, 'execute')
        .mockRejectedValueOnce(
          new ConflictException('Quotation in invalid state'),
        );

      await expect(
        controller.approve('quote-123', 'Comments', mockUser),
      ).rejects.toThrow(ConflictException);
    });
  });

  // 7. Submit to Back Office
  describe('submitToBackOffice', () => {
    it('allows ADMIN, BACK_OFFICE, and AGENT roles on submitToBackOffice', () => {
      const roles = Reflect.getMetadata(
        ROLES_KEY,
        QuotationController.prototype.submitToBackOffice,
      );

      expect(roles).toEqual(
        expect.arrayContaining([
          RoleType.ADMIN,
          RoleType.BACK_OFFICE,
          RoleType.AGENT,
        ]),
      );
    });

    it('submits a selected quotation to back office for a BACK_OFFICE user', async () => {
      const backOfficeUser: RequestUser = {
        ...mockUser,
        id: 'bo-1',
        userId: 'bo-1',
        role: RoleType.BACK_OFFICE,
        roles: [RoleType.BACK_OFFICE],
        workspaces: ['OPERATIONS'],
      };

      const result = await controller.submitToBackOffice(
        'quote-123',
        backOfficeUser,
      );

      expect(result).toEqual({
        success: true,
        alreadySubmitted: false,
        quotation: {
          id: 'quote-123',
          quotationCode: 'QT-000001',
          backOfficeSubmittedAt: expect.any(Date),
          backOfficeSubmittedById: 'bo-1',
        },
        message: 'Selected quotation submitted to back office successfully.',
      });
    });

    it('throws BadRequestException listing missing customer fields when canApprove is false', async () => {
      completionService.getCompletion.mockResolvedValueOnce({
        canApprove: false,
        sections: [
          { section: 'coverage', missing: [] },
          {
            section: 'customer',
            completedCount: 1,
            missing: [
              { field: 'phone', label: 'Mobile Number' },
              { field: 'email', label: 'Email Address' },
            ],
          },
        ],
      });

      let caught: any;
      try {
        await controller.submitToBackOffice('quote-123', mockUser);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(BadRequestException);
      expect(caught.getResponse()).toMatchObject({
        errorCode: 'QUOTATION_INCOMPLETE_FOR_SUBMISSION',
        message: expect.stringContaining('currently 1/2'),
      });
      expect(caught.getResponse().message).toContain('Mobile Number, Email Address');
    });
  });
});
