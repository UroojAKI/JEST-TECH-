import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
  ParseUUIDPipe,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags, ApiOperation } from '@nestjs/swagger';
import { RoleType, EndorsementType } from '@prisma/client';
import { EndorsementService } from '../../endorsements/services/endorsement.service';

import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/decorators/current-user.decorator';
import { PaginationDto } from '../../../common/pagination/pagination.dto';
import { CreatePolicyDto } from '../dto/create-policy.dto';
import { UpdatePolicyDto } from '../dto/update-policy.dto';
import { RenewPolicyDto } from '../dto/renew-policy.dto';
import { RecordLostRenewalDto } from '../dto/record-lost-renewal.dto';
import { CancelPolicyService } from '../services/commands/cancel-policy.service';
import { RenewPolicyService } from '../services/commands/renew-policy.service';
import { GetPolicyService } from '../services/queries/get-policy.service';
import { GetPolicyHistoryService } from '../services/queries/get-policy-history.service';
import { PrismaService } from '../../../database/prisma.service';
import { RenewalEngineService } from '../services/renewal-engine.service';
import { RenewalNoticePdfService } from '../services/renewal-notice-pdf.service';
import { RenewalSchedulerCron } from '../crons/renewal-scheduler.cron';
import { IssuePolicyService } from '../services/commands/issue-policy.service';
import { BackOfficeQueueService } from '../services/queries/back-office-queue.service';
import { PolicyRepository } from '../repositories/policy.repository';
import { ResourceAuthorizationService } from '../../../common/services/resource-authorization.service';
import { PolicyMapper } from '../mappers/policy.mapper';

@ApiTags('Policies & Renewal Engine')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('policies')
export class PoliciesController {
  constructor(
    private readonly cancelPolicyService: CancelPolicyService,
    private readonly renewPolicyService: RenewPolicyService,
    private readonly getPolicyService: GetPolicyService,
    private readonly getPolicyHistoryService: GetPolicyHistoryService,
    private readonly prisma: PrismaService,
    private readonly renewalEngineService: RenewalEngineService,
    private readonly renewalSchedulerCron: RenewalSchedulerCron,
    private readonly issuePolicyService: IssuePolicyService,
    private readonly backOfficeQueueService: BackOfficeQueueService,
    private readonly policyRepository: PolicyRepository,
    private readonly authzService: ResourceAuthorizationService,
    private readonly endorsementService: EndorsementService,
    @Optional()
    private readonly renewalNoticePdfService?: RenewalNoticePdfService,
  ) {}

  @Post('issue')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'Issue policy from quotation with validation gates',
  })
  async issuePolicyDirect(
    @Body() dto: CreatePolicyDto,
    @CurrentUser() user: RequestUser,
  ) {
    const quotationId = dto.quotationId;
    if (!quotationId)
      throw new BadRequestException(
        'quotationId is required to issue a policy.',
      );
    await this.backOfficeQueueService.validateIssuanceGates(quotationId, user);
    return this.issuePolicyService.execute(
      {
        ...dto,
        quotationId,
        issueSource: dto.issueSource || 'DIRECT_ISSUANCE',
      },
      user.id,
      user,
    );
  }

  @Post()
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  @ApiOperation({
    summary: 'Create policy from quotation or proposal with validation gates',
  })
  async createPolicyRoot(
    @Body() dto: CreatePolicyDto,
    @CurrentUser() user: RequestUser,
  ) {
    let quotationId = dto.quotationId;
    if (!quotationId && dto.proposalId) {
      const proposal = await this.prisma.proposal.findUnique({
        where: { id: dto.proposalId },
      });
      if (proposal?.quotationId) quotationId = proposal.quotationId;
    }
    if (!quotationId)
      throw new BadRequestException(
        'A valid quotationId or proposalId is required to create a policy.',
      );
    await this.backOfficeQueueService.validateIssuanceGates(quotationId, user);
    return this.issuePolicyService.execute(
      { ...dto, quotationId, issueSource: 'POLICY_CONVERSION' },
      user.id,
      user,
    );
  }

  @Get('renewals/kpis')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Get authoritative Renewal Engine lifecycle KPIs (distinct policies & period-scoped)' })
  async getRenewalKpis(
    @CurrentUser() user: RequestUser,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const isAdmin =
      user.role === RoleType.ADMIN || user.role === RoleType.BACK_OFFICE;
    const companyId = user.companyId || (user as any).organizationId;
    // F-009 FIX: Always scope to companyId via policy relation; isAdmin only removes agentId filter
    const taskWhere: any = isAdmin
      ? { policy: { companyId } }
      : { policy: { companyId }, agentId: user.id };

    const fromDate = from ? new Date(from) : null;
    const toDate = to ? new Date(to) : null;
    const validFrom = fromDate && !Number.isNaN(fromDate.getTime()) ? fromDate : null;
    const validTo = toDate && !Number.isNaN(toDate.getTime()) ? toDate : null;
    const periodFilter =
      validFrom || validTo
        ? {
            createdAt: {
              ...(validFrom ? { gte: validFrom } : {}),
              ...(validTo ? { lte: validTo } : {}),
            },
          }
        : {};

    const now = new Date();
    const startOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
    );
    const endOfToday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      23,
      59,
      59,
    );
    const in7 = new Date(startOfToday);
    in7.setDate(in7.getDate() + 7);
    const in15 = new Date(startOfToday);
    in15.setDate(in15.getDate() + 15);
    const in30 = new Date(startOfToday);
    in30.setDate(in30.getDate() + 30);

    const policyRenewalWhere: any = {
      ...(isAdmin
        ? { policy: { companyId } }
        : { policy: { companyId, createdById: user.id } }),
      ...periodFilter,
    };

    const renewalQuoteWhere: any = {
      companyId,
      renewalOfPolicyId: { not: null },
      deletedAt: null,
      ...(!isAdmin ? { createdById: user.id } : {}),
      ...periodFilter,
    };

    const [
      pendingTasks,
      renewedRows,
      lostTaskRows,
      opportunityTaskRows,
      generatedQuotes,
      acceptedQuotes,
    ] = await Promise.all([
      this.prisma.renewalTask.findMany({
        where: {
          ...taskWhere,
          status: { in: ['PENDING', 'QUOTED'] },
        },
        select: { policyId: true, dueDate: true },
      }),
      this.prisma.policyRenewal.findMany({
        where: policyRenewalWhere,
        select: { policyId: true, premiumAmount: true },
      }),
      this.prisma.renewalTask.findMany({
        where: { ...taskWhere, status: 'CANCELLED', ...periodFilter },
        select: { policyId: true },
        distinct: ['policyId'],
      }),
      this.prisma.renewalTask.findMany({
        where: { ...taskWhere, status: { in: ['PENDING', 'QUOTED'] } },
        select: { policyId: true },
        distinct: ['policyId'],
      }),
      typeof this.prisma.quotation?.findMany === 'function'
        ? this.prisma.quotation.findMany({
            where: renewalQuoteWhere,
            select: { renewalOfPolicyId: true },
            distinct: ['renewalOfPolicyId'],
          })
        : Promise.resolve([]),
      typeof this.prisma.quotation?.findMany === 'function'
        ? this.prisma.quotation.findMany({
            where: {
              ...renewalQuoteWhere,
              status: { in: ['ACCEPTED', 'CONVERTED_TO_POLICY'] as any },
            },
            select: { renewalOfPolicyId: true },
            distinct: ['renewalOfPolicyId'],
          })
        : Promise.resolve([]),
    ]);

    // R-06/R-23 FIX: Deduplicate by policyId so a policy with multiple offset tasks is counted once.
    const dueTodayIds = new Set<string>();
    const in7Ids = new Set<string>();
    const in15Ids = new Set<string>();
    const in30Ids = new Set<string>();
    const overdueIds = new Set<string>();

    for (const task of pendingTasks) {
      const due = new Date(task.dueDate);
      if (Number.isNaN(due.getTime())) continue;
      if (due < startOfToday) overdueIds.add(task.policyId);
      else if (due <= endOfToday) {
        dueTodayIds.add(task.policyId);
        in7Ids.add(task.policyId);
      } else if (due <= in7) in7Ids.add(task.policyId);
      else if (due <= in15) in15Ids.add(task.policyId);
      else if (due <= in30) in30Ids.add(task.policyId);
    }

    const dueToday = dueTodayIds.size;
    const in7Days = in7Ids.size;
    const in15Days = in15Ids.size;
    const in30Days = in30Ids.size;
    const overdue = overdueIds.size;

    const renewedPolicyIds = new Set<string>();
    let recoveredSum = 0;
    for (const row of renewedRows) {
      if (row.policyId) renewedPolicyIds.add(row.policyId);
      recoveredSum += Number(row.premiumAmount || 0);
    }

    const policiesRenewed = renewedPolicyIds.size;
    const policiesLost = lostTaskRows.length;
    const renewalOpportunities = opportunityTaskRows.length;
    const quotationsGenerated = generatedQuotes.length;
    const quotationsAccepted = acceptedQuotes.length;

    // R-23 FIX: Retention rate = policies renewed / (policies renewed + policies lost)
    const decidedCount = policiesRenewed + policiesLost;
    const retentionRate =
      decidedCount > 0 ? Number(((policiesRenewed / decidedCount) * 100).toFixed(1)) : 0;

    return {
      // Backward-compatible summary fields
      dueToday,
      in7Days,
      in15Days,
      in30Days,
      overdue,
      completed: policiesRenewed,
      conversionPercentage: `${retentionRate.toFixed(1)}%`,
      recoveredRevenue: `₹${recoveredSum.toLocaleString('en-IN')}`,
      // Canonical R-23 lifecycle KPIs
      renewalOpportunities,
      policiesDue: {
        dueToday,
        in7Days,
        in15Days,
        in30Days,
        overdue,
      },
      quotationsGenerated,
      quotationsAccepted,
      policiesRenewed,
      policiesLost,
      recoveredPremiumAmount: recoveredSum,
      retentionRate,
      reportingPeriod: {
        from: validFrom ? validFrom.toISOString() : null,
        to: validTo ? validTo.toISOString() : null,
      },
    };
  }

  @Get('renewals/upcoming')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary:
      'Deprecated alias for canonical /policies/renewals/queue worklist (kept for backward compatibility)',
  })
  async getUpcomingRenewals(
    @Query('range') range?: string,
    @CurrentUser() user?: RequestUser,
  ) {
    if (!user) throw new BadRequestException('Authenticated user is required');
    const queue = await this.renewalEngineService.getRenewalQueue(user, {
      urgency: range && range !== 'ALL' ? range : undefined,
      limit: 50,
    });
    return queue.data;
  }

  @Post('renewals/:id/lost')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Capture lost renewal reason analysis' })
  async captureLostReason(
    @Param('id') taskOrPolicyId: string,
    @Body() dto: RecordLostRenewalDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.renewalEngineService.markRenewalLost(taskOrPolicyId, dto, user);
  }

  @Get('renewal/pipeline')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  async getRenewalPipeline(
    @Query() pagination: PaginationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.renewalEngineService.getRenewalPipeline(user, pagination);
  }

  @Get('renewals/queue')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary:
      'Get authoritative Renewal Executive Queue with NCB roll-over and urgency breakdown',
  })
  async getRenewalQueue(
    @Query('search') search?: string,
    @Query('urgency') urgency?: string,
    @Query('status') status?: string,
    @Query('productType') productType?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('maxDays') maxDays?: string,
    @CurrentUser() user?: RequestUser,
  ) {
    if (!user) throw new BadRequestException('Authenticated user is required');
    return this.renewalEngineService.getRenewalQueue(user, {
      search,
      urgency,
      status,
      productType,
      page: page ? parseInt(page) : undefined,
      limit: limit ? parseInt(limit) : undefined,
      maxDays:
        maxDays !== undefined && maxDays !== '' && !isNaN(Number(maxDays))
          ? Number(maxDays)
          : undefined,
    });
  }

  @Post('renewals/:id/remind')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Dispatch on-demand renewal reminder to customer' })
  async triggerManualReminder(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.renewalEngineService.triggerManualReminder(id, user);
  }

  @Post('renewals/:id/escalate')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  @ApiOperation({
    summary: 'Escalate critical expiring renewal to Branch Management',
  })
  async escalateRenewal(
    @Param('id') id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.renewalEngineService.escalateRenewal(id, user);
  }

  @Get('renewals/:id/notice-pdf')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'Generate and download personalized renewal notice PDF',
  })
  async downloadRenewalNoticePdf(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Res() res: Response,
  ) {
    if (!this.renewalNoticePdfService) {
      throw new ServiceUnavailableException(
        'Renewal notice PDF service is unavailable.',
      );
    }

    const result = await this.renewalNoticePdfService.generateRenewalNoticePdf(
      id,
      {
        userId: user.id,
        companyId: user.companyId || '',
        role: user.role,
        roles: user.roles,
      },
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${result.fileName}"`,
    );
    res.setHeader('Content-Length', String(result.buffer.length));
    return res.send(result.buffer);
  }

  @Post('renewal/trigger-scan')
  @Roles(RoleType.ADMIN)
  async triggerRenewalScan() {
    return this.renewalSchedulerCron.runManually();
  }

  @Get('audit-report')
  @Roles(RoleType.ADMIN)
  @ApiOperation({
    summary:
      'Authoritative policy audit report with full financial and quotation breakdown (Admin only)',
  })
  getAuditReport(
    @Query() pagination: PaginationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.getPolicyService.executeAll(pagination, user);
  }

  @Get()
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  findAll(
    @Query() pagination: PaginationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.getPolicyService.executeAll(pagination, user);
  }

  @Get(':id')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  findOne(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.getPolicyService.executeOne(id, user);
  }

  @Patch(':id')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  @ApiOperation({
    summary: 'Update policy editable metadata and contact notes (creates pending change request for official policies)',
  })
  async update(
    @Param('id') id: string,
    @Body() dto: UpdatePolicyDto,
    @CurrentUser() user: RequestUser,
  ) {
    const policy = await this.policyRepository.findDetail(id);
    if (!policy || policy.deletedAt) {
      throw new NotFoundException(`Policy with ID ${id} not found`);
    }
    this.authzService.authorize(user, 'POLICY', 'UPDATE', policy);

    const isOfficialPolicy = [
      'ISSUED',
      'ACTIVE',
      'RENEWED',
      'LAPSED',
      'PENDING_RENEWAL',
    ].includes(policy.status);

    if (isOfficialPolicy) {
      // Per Section 4.5 & REQ-3: Editing an existing official policy creates a change request;
      // it must not directly overwrite official policy fields until approved.
      const reason =
        (dto as any).reason ||
        'User-initiated modification to official policy details';
      const changeRequest = await this.endorsementService.createEndorsement(
        id,
        EndorsementType.GENERAL_CHANGE,
        reason,
        user.id,
        dto as any,
        user,
      );

      return {
        message:
          'Policy modification request submitted for approval. Changes will not take effect until approved by an Admin or Back-Office user.',
        isPendingApproval: true,
        changeRequest,
        policy: PolicyMapper.toResponse(policy),
      };
    }

    // For DRAFT policies, only Admin may apply direct updates without an approval request
    if (
      user.role !== RoleType.ADMIN &&
      String(user.role || '').toUpperCase() !== 'ADMIN'
    ) {
      throw new ForbiddenException(
        'Direct policy updates are restricted to Admin. Please submit an Edit Request for approval.',
      );
    }

    const updated = await this.policyRepository.update(
      id,
      dto as any,
      undefined,
      dto.version,
    );
    return PolicyMapper.toResponse(updated);
  }

  @Get(':id/history')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  getHistory(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.getPolicyHistoryService.execute(id, user);
  }

  @Post(':id/renew')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  renew(
    @Param('id') id: string,
    @Body() dto: RenewPolicyDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.renewPolicyService.execute(id, dto, user.id, user);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  cancel(
    @Param('id') id: string,
    @Body('comments') comments: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.cancelPolicyService.execute(id, comments, user.id, user);
  }
}
