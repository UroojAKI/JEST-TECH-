import {
  BadRequestException,
  ForbiddenException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Patch,
  Query,
  UseGuards,
  ParseUUIDPipe,
  Optional,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { RoleType, QuotationStatus } from '@prisma/client';
import { SkipThrottle } from '@nestjs/throttler';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/decorators/current-user.decorator';

import { CreateQuotationDto } from '../dto/create-quotation.dto';
import { CreateMotorCaptureDto } from '../dto/create-motor-capture.dto';
import {
  CalculateComparativeQuotesDto,
  EnterpriseCompareDto,
} from '../dto/calculate-quotes.dto';
import { CustomerAcceptanceDto } from '../dto/customer-acceptance.dto';
import { ContactsService } from '../../contacts/services/contacts.service';
import { NumberingEngineService } from '../../administration/services/numbering-engine/numbering-engine.service';
import { seedInsurers } from '../../../common/seeds/seed-insurers';
import { GenerateQuotationService } from '../services/commands/generate-quotation.service';
import { ApproveQuotationService } from '../services/commands/approve-quotation.service';
import { RejectQuotationService } from '../services/commands/reject-quotation.service';
import { ConvertQuotationService } from '../services/commands/convert-quotation.service';
import { AcceptQuotationService } from '../services/commands/accept-quotation.service';
import {
  CreateQuotationVersionService,
  CreateQuotationVersionInputDto,
} from '../services/commands/create-quotation-version.service';
import { GetQuotationService } from '../services/queries/get-quotation.service';
import { CompareQuotationService } from '../services/queries/compare-quotation.service';
import { GetQuotationHistoryService } from '../services/queries/get-quotation-history.service';
import { ComparisonService } from '../engine/comparison.service';
import { PrismaService } from '../../../database/prisma.service';
import { PaginationDto } from '../../../common/pagination/pagination.dto';
import { MotorCalculationService } from '../../motor/services/motor-calculation.service';
import { QuotationCompletionService } from '../services/queries/quotation-completion.service';

import { CreateMotorQuotationCommand } from '../services/commands/create-motor-quotation.command';

import { VehicleDataService } from '../../motor/services/vehicle-data.service';

@ApiTags('Quotations & Motor Wizard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('quotations')
export class QuotationController {
  constructor(
    private readonly generateQuotationService: GenerateQuotationService,
    private readonly approveQuotationService: ApproveQuotationService,
    private readonly rejectQuotationService: RejectQuotationService,
    private readonly convertQuotationService: ConvertQuotationService,
    private readonly acceptQuotationService: AcceptQuotationService,
    private readonly createQuotationVersionService: CreateQuotationVersionService,
    private readonly getQuotationService: GetQuotationService,
    private readonly compareQuotationService: CompareQuotationService,
    private readonly getQuotationHistoryService: GetQuotationHistoryService,
    private readonly comparisonEngine: ComparisonService,
    private readonly prisma: PrismaService,
    private readonly motorCalculationService: MotorCalculationService,
    private readonly contactsService: ContactsService,
    private readonly numberingEngine: NumberingEngineService,
    private readonly quotationCompletionService: QuotationCompletionService,
    @Optional()
    private readonly createMotorQuotationCommand?: CreateMotorQuotationCommand,
    @Optional()
    private readonly vehicleDataService?: VehicleDataService,
  ) {}

  @Get('check-vehicle')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'Check if a vehicle already has an active policy or quotation running',
  })
  async checkVehicle(
    @Query('registrationNumber') registrationNumber: string,
    @CurrentUser() user: RequestUser,
  ) {
    if (!this.vehicleDataService) {
      return { hasExisting: false };
    }
    const companyId = user.companyId || (user as any).organizationId;
    return this.vehicleDataService.checkVehicleRunningPolicy(
      registrationNumber,
      companyId,
    );
  }

  @Post('motor-capture')
  @HttpCode(HttpStatus.CREATED)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary:
      'Capture a Motor quotation using authoritative backend calculation and transactional command.',
  })
  async motorCapture(
    @Body() dto: CreateMotorCaptureDto,
    @CurrentUser() user: RequestUser,
  ) {
    if (!this.createMotorQuotationCommand) {
      throw new BadRequestException('CreateMotorQuotationCommand service is not available');
    }
    return this.createMotorQuotationCommand.execute(dto, user);
  }

  @Get('insurers')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Get active partner insurers for quotation forms' })
  async getActiveInsurers() {
    let insurers = await this.prisma.insurer.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
    if (insurers.length === 0) {
      await seedInsurers(this.prisma);
      insurers = await this.prisma.insurer.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
      });
    }
    return insurers;
  }

  @SkipThrottle()
  @Post('calculate')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  async calculate(@Body() dto: CalculateComparativeQuotesDto) {
    return this.comparisonEngine.generateComparativeQuotesAsync(dto);
  }

  @SkipThrottle()
  @Post('enterprise-compare')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Enterprise Multi-Insurer Quotation Gateway' })
  enterpriseCompare(@Body() dto: EnterpriseCompareDto) {
    return this.comparisonEngine.generateEnterpriseInsurerComparisons(dto);
  }

  /**
   * Retired intentionally. Motor issuance is now owned by POST /motor/quotes/:id/issue
   * and can only be executed after the backend workflow gate passes.
   */
  @Post('wizard/issue-policy')
  @HttpCode(HttpStatus.GONE)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  retiredMotorIssuanceEndpoint() {
    return {
      message:
        'This issuance endpoint is retired. Use POST /motor/quotes/:id/issue after payment and workflow gates pass.',
    };
  }

  @Post()
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  create(@Body() dto: CreateQuotationDto, @CurrentUser() user: RequestUser) {
    return this.generateQuotationService.execute(dto, user.id, user);
  }

  @Get()
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  findAll(
    @CurrentUser() user: RequestUser,
    @Query() pagination: PaginationDto,
  ) {
    return this.getQuotationService.executeAll(user, pagination);
  }

  @Get(':id/completion')
  @SkipThrottle({
    default: true,
    authentication: true,
    login: true,
    upload: true,
    report: true,
  })
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary:
      'Evaluate dynamic checklist and progressive quotation completion percentage (§24, AUD-033)',
  })
  getCompletion(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.quotationCompletionService.getCompletion(id, user);
  }

  @Get(':id')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.getQuotationService.executeOne(id, user);
  }

  @Get(':id/history')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  getHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.getQuotationHistoryService.execute(id, user);
  }

  @Post('compare')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  compare(@Body('ids') ids: string[], @CurrentUser() user: RequestUser) {
    return this.compareQuotationService.execute(ids, user);
  }

  @Post(':id/submit-to-back-office')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'Explicitly hand off the selected quotation to the back-office workbench',
  })
  async submitToBackOffice(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    // Reuse the canonical quotation authorization path before performing a write.
    await this.getQuotationService.executeOne(id, user);

    const companyId = user.companyId || (user as any).organizationId;
    if (!companyId) {
      throw new ForbiddenException('Company context is required to submit a quotation to back office');
    }

    const quotation = await this.prisma.quotation.findFirst({
      where: { id, companyId, deletedAt: null },
      include: {
        case: { select: { id: true, selectedQuoteId: true } },
        healthCase: { select: { id: true, selectedQuoteId: true } },
        lifeCase: { select: { id: true, selectedQuoteId: true } },
      },
    });
    if (!quotation) {
      throw new ForbiddenException('Quotation not found in the current company workspace');
    }

    let normalizedInsurerName = String(quotation.insurerName || '').trim().toLowerCase();
    if (!quotation.insurerId && normalizedInsurerName && normalizedInsurerName !== 'partner insurer') {
      // Auto-heal missing insurerId by resolving against active Insurer master
      let matched = await this.prisma.insurer.findFirst({
        where: {
          OR: [
            { name: { equals: quotation.insurerName.trim(), mode: 'insensitive' } },
            { name: { contains: quotation.insurerName.trim(), mode: 'insensitive' } },
            { code: { equals: quotation.insurerName.trim().toUpperCase().replace(/\s+/g, '_') } },
          ],
          isActive: true,
        },
      });

      if (!matched && quotation.insurerName.trim()) {
        const sanitizedCode = quotation.insurerName.trim().toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 30);
        try {
          matched = await this.prisma.insurer.create({
            data: {
              name: quotation.insurerName.trim(),
              code: `${sanitizedCode}_${Date.now().toString(36).toUpperCase()}`,
              isActive: true,
            },
          });
        } catch {
          matched = await this.prisma.insurer.findFirst({ where: { isActive: true } });
        }
      }

      if (matched) {
        await this.prisma.quotation.update({
          where: { id: quotation.id },
          data: { insurerId: matched.id, insurerName: matched.name },
        });
        quotation.insurerId = matched.id;
        quotation.insurerName = matched.name;
        normalizedInsurerName = matched.name.toLowerCase();
      }
    }

    if (!quotation.insurerId || !normalizedInsurerName || normalizedInsurerName === 'partner insurer') {
      throw new BadRequestException('This quotation does not have a valid insurer master record. Correct the insurer identity before Back Office handoff.');
    }
    const activeInsurer = await this.prisma.insurer.findFirst({
      where: { id: quotation.insurerId, isActive: true },
      select: { id: true },
    });
    if (!activeInsurer) {
      throw new BadRequestException('The selected insurer is not active in Insurer Master. Refresh the insurer selection before Back Office handoff.');
    }
    if (quotation.productType === 'MOTOR') {
      const acceptance = (quotation.motorMetadata as any)?.customerAcceptance;
      if (!acceptance?.evidenceMethod || !acceptance?.timestamp) {
        throw new BadRequestException('Record customer acceptance with its evidence method before submitting this Motor quotation to Back Office.');
      }
    }
    if (quotation.status === 'REJECTED' || quotation.status === 'EXPIRED' || quotation.status === 'CONVERTED_TO_POLICY') {
      throw new BadRequestException(`A quotation in ${quotation.status} status cannot be submitted to back office`);
    }
    if (quotation.case && quotation.case.selectedQuoteId !== id) {
      throw new BadRequestException('Select this quotation in its motor quotation case before submitting it to back office');
    }
    if (quotation.case && this.prisma.motorQuotationCase?.updateMany) {
      await this.prisma.motorQuotationCase.updateMany({
        where: { id: quotation.case.id },
        data: { selectedQuoteId: id, status: 'BACK_OFFICE_REVIEW' },
      });
      quotation.case.selectedQuoteId = id;
    }
    if (quotation.healthCase) {
      await this.prisma.healthQuotationCase.updateMany({
        where: { id: quotation.healthCase.id, status: { not: 'COMPLETED' } },
        data: { selectedQuoteId: id, status: 'SELECTED' },
      });
      quotation.healthCase.selectedQuoteId = id;
    }
    if (quotation.lifeCase) {
      await this.prisma.lifeQuotationCase.updateMany({
        where: { id: quotation.lifeCase.id, status: { not: 'CONVERTED' } },
        data: { selectedQuoteId: id, status: 'APPROVED' },
      });
      quotation.lifeCase.selectedQuoteId = id;
    }

    if (!quotation.policyType && (quotation.productType === 'HEALTH' || quotation.healthCase)) {
      const pType =
        (quotation.healthMetadata as any)?.policyForm ||
        quotation.healthPlanCategory ||
        'NEW_POLICY';
      await this.prisma.quotation.update({
        where: { id: quotation.id },
        data: { policyType: pType },
      });
      quotation.policyType = pType;
    }
    if (!quotation.policyType && (quotation.productType === 'LIFE' || quotation.lifeCase)) {
      const pType =
        (quotation.lifeMetadata as any)?.policyForm ||
        quotation.lifePlanCategory ||
        'TERM_LIFE';
      await this.prisma.quotation.update({
        where: { id: quotation.id },
        data: { policyType: pType },
      });
      quotation.policyType = pType;
    }

    const completion = await this.quotationCompletionService.getCompletion(id, user);
    if (!completion.canApprove) {
      const isNonMotor =
        quotation.productType === 'HEALTH' ||
        quotation.productType === 'LIFE' ||
        Boolean(quotation.lifeCaseId) ||
        Boolean(quotation.healthCaseId) ||
        Boolean(quotation.lifeCase) ||
        Boolean(quotation.healthCase);
      const minCustomerDetails = isNonMotor ? 1 : 2;

      const coverageSection = completion.sections?.find((s) => s.section === 'coverage');
      const customerSection = completion.sections?.find((s) => s.section === 'customer');
      const custCompleted = customerSection?.completedCount ?? 0;
      const coverageMissing = coverageSection?.missing || [];

      const reasons: string[] = [];
      if (coverageMissing.length > 0) {
        reasons.push(
          `Missing coverage details: ${coverageMissing.map((m) => m.label).join(', ')}`,
        );
      }
      if (custCompleted < minCustomerDetails) {
        const missingLabels = (customerSection?.missing || []).map((m) => m.label);
        reasons.push(
          `Provide at least ${minCustomerDetails} customer detail(s) (currently ${custCompleted}/${minCustomerDetails}${missingLabels.length ? `; missing: ${missingLabels.join(', ')}` : ''})`,
        );
      }
      const message =
        reasons.length > 0
          ? `Quotation is incomplete and cannot be submitted to back office. ${reasons.join('. ')}.`
          : 'Quotation is incomplete and cannot be submitted to back office.';
      throw new BadRequestException({
        message,
        errorCode: 'QUOTATION_INCOMPLETE_FOR_SUBMISSION',
        completion,
      });
    }

    const submittedAt = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.quotation.updateMany({
        where: {
          id,
          companyId,
          deletedAt: null,
          backOfficeSubmittedAt: null,
        },
        data: {
          backOfficeSubmittedAt: submittedAt,
          backOfficeSubmittedById: user.id,
          version: { increment: 1 },
          status:
            quotation.status === QuotationStatus.DRAFT
              ? QuotationStatus.PENDING_APPROVAL
              : quotation.status,
          ...(quotation.productType === 'MOTOR'
            ? { workflowState: 'PROPOSAL_IN_PROGRESS' as any, issuanceStatus: 'SUBMITTED' as any }
            : {}),
        },
      });

      if (updated.count === 1) {
        await tx.quotationHistory.create({
          data: {
            quotationId: id,
            status: 'BACK_OFFICE_SUBMITTED',
            comments: 'Selected quotation explicitly submitted to the back-office workbench.',
            createdById: user.id,
          },
        });
      }

      const current = await tx.quotation.findFirst({
        where: { id, companyId, deletedAt: null },
        select: {
          id: true,
          quotationCode: true,
          backOfficeSubmittedAt: true,
          backOfficeSubmittedById: true,
        },
      });
      return { alreadySubmitted: updated.count === 0, quotation: current };
    });

    return {
      success: true,
      ...result,
      message: result.alreadySubmitted
        ? 'This quotation was already submitted to back office; no duplicate handoff was created.'
        : 'Selected quotation submitted to back office successfully.',
    };
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('comments') comments: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.approveQuotationService.execute(
      id,
      comments,
      user.id,
      user.role,
    );
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body('comments') comments: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.rejectQuotationService.execute(id, comments, user.id);
  }

  @Post(':id/convert')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  convert(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.convertQuotationService.execute(id, user.id);
  }

  @Post([':id/accept', ':id/customer-acceptance'])
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary:
      'Customer accepts a quotation version (locks version, qualifies lead, supersedes competing drafts)',
  })
  accept(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CustomerAcceptanceDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.acceptQuotationService.execute(id, user.id, dto, user);
  }

  @Post(':id/versions')
  @HttpCode(HttpStatus.CREATED)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary:
      'Create an immutable revision version (V2, V3...) under an existing quotation',
  })
  createVersion(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateQuotationVersionInputDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.createQuotationVersionService.execute(id, dto, user.id);
  }

  @Get(':id/versions')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'List all revision version snapshots for a quotation',
  })
  async getVersions(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    // Verify the quotation exists and actor has access (via getQuotationService)
    await this.getQuotationService.executeOne(id, user); // will throw if unauthorized
    return this.prisma.quotationVersion.findMany({
      where: { quotationId: id },
      orderBy: { versionNumber: 'desc' },
      include: {
        createdBy: { select: { id: true, firstName: true, lastName: true } },
      },
    });
  }

  @Patch(':id/details')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary:
      'Save missing details inline and dynamically recalculate completion percentage',
  })
  async updateDetails(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() details: Record<string, any>,
    @CurrentUser() user: RequestUser,
  ) {
    return this.quotationCompletionService.updateDetails(id, details, user);
  }
}
