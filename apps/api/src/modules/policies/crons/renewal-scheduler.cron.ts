import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../../../database/prisma.service';
import { PolicyStatus, RenewalJobStatus } from '@prisma/client';
import { withDistributedLock } from '../../../common/utils/distributed-lock.util';
import {
  CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
  RENEWAL_JOB_DEFAULT_OPTIONS,
  buildRenewalIdempotencyKey,
  resolveEffectiveRenewalExpiry,
  resolveRenewalConfiguration,
  resolveRenewalDates,
} from '../utils/renewal-record-resolver';

@Injectable()
export class RenewalSchedulerCron {
  private readonly logger = new Logger(RenewalSchedulerCron.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue('renewal-reminders') private readonly renewalQueue: Queue,
  ) {}

  @Cron('0 2 * * *')
  async handleCron() {
    return withDistributedLock(
      this.prisma,
      'cron:renewal-scheduler-scan',
      () => this.runManually(),
      this.logger,
    );
  }

  async runManually() {
    this.logger.log('Starting company-batched renewal scheduler scan...');
    try {
      const now = new Date();
      let totalQueued = 0;
      let completedCompanies = 0;
      let failedCompanies = 0;
      let skippedCompanies = 0;
      const errors: Array<{ companyId: string; companyName: string; error: string }> = [];

      // Scan and process per active company to maintain strict tenant isolation
      const companies = await this.prisma.company.findMany({
        where: { isActive: true },
        select: { id: true, name: true },
      });

      for (const company of companies) {
        if (!company.id) {
          skippedCompanies++;
          continue;
        }
        try {
          const queued = await this.processCompanyRenewals(company.id, now);
          totalQueued += queued;
          completedCompanies++;
        } catch (err: any) {
          failedCompanies++;
          const message = err?.message || String(err);
          errors.push({
            companyId: company.id,
            companyName: company.name,
            error: message,
          });
          this.logger.error(
            `Failed renewal scan for company ${company.name} (${company.id})`,
            err?.stack || message,
          );
        }
      }

      const overallSuccess = failedCompanies === 0;
      this.logger.log(
        `Durable renewal scan finished across ${companies.length} companies (completed=${completedCompanies}, failed=${failedCompanies}, skipped=${skippedCompanies}, dispatched=${totalQueued}).`,
      );
      return {
        success: overallSuccess,
        totalCompanies: companies.length,
        completedCompanies,
        failedCompanies,
        skippedCompanies,
        totalQueued,
        errors,
      };
    } catch (error: any) {
      this.logger.error('Failed to run renewal scheduler scan', error);
      return {
        success: false,
        totalCompanies: 0,
        completedCompanies: 0,
        failedCompanies: 0,
        skippedCompanies: 0,
        totalQueued: 0,
        errors: [{ companyId: 'GLOBAL', companyName: 'GLOBAL', error: error.message }],
        error: error.message,
      };
    }
  }

  async processCompanyRenewals(companyId: string, now: Date): Promise<number> {
    // 0. Auto-activate any ISSUED policies that reached their effectiveDate for THIS company
    const activated = await this.prisma.policy.updateMany({
      where: {
        companyId,
        status: PolicyStatus.ISSUED,
        effectiveDate: { lte: now },
      },
      data: {
        status: PolicyStatus.ACTIVE,
      },
    });
    if (activated.count > 0) {
      this.logger.log(
        `Company ${companyId}: Auto-activated ${activated.count} ISSUED policies whose effectiveDate was reached.`,
      );
    }

    // 1. Resolve global look-ahead window (per-product offsets are resolved per policy below)
    const baseConfig = await resolveRenewalConfiguration(this.prisma);
    const maxLookAhead = Math.max(baseConfig.lookAheadDays, 60);
    const lookAheadDate = new Date(now);
    lookAheadDate.setDate(lookAheadDate.getDate() + maxLookAhead);

    const policies = await this.prisma.policy.findMany({
      where: {
        companyId,
        deletedAt: null,
        status: {
          in: [PolicyStatus.ACTIVE, PolicyStatus.PENDING_RENEWAL],
        },
        OR: [
          { expiryDate: { lte: lookAheadDate } },
          { odExpiryDate: { lte: lookAheadDate } },
          { tpExpiryDate: { lte: lookAheadDate } },
        ],
      },
      include: {
        quotation: { select: { productType: true, policyType: true, healthCaseId: true, lifeCaseId: true } },
        vehicle: { select: { category: true } },
      },
    });

    // 2. Persist authoritative RenewalJob obligations (per offset & renewalCycle)
    //    and maintain ONE canonical RenewalTask per policy (offsetDays = 30).
    for (const policy of policies) {
      const resolvedExpiry = resolveEffectiveRenewalExpiry(policy);
      const effectiveExpiryDate = resolvedExpiry.effectiveExpiryDate;
      const renewalCycle = effectiveExpiryDate.getFullYear();
      const config = await resolveRenewalConfiguration(this.prisma, policy);
      const daysRemaining = Math.ceil(
        (effectiveExpiryDate.getTime() - now.getTime()) / 86_400_000,
      );

      // Skip policies beyond their product-specific look-ahead window
      if (daysRemaining > config.lookAheadDays) continue;

      // R-07 FIX: Maintain ONE canonical RenewalTask per policy instead of spawning duplicates per offset
      if (policy.createdById && daysRemaining <= CANONICAL_RENEWAL_TASK_OFFSET_DAYS) {
        const canonicalDates = resolveRenewalDates(policy, CANONICAL_RENEWAL_TASK_OFFSET_DAYS);
        const taskPriority =
          daysRemaining <= 0
            ? 'CRITICAL'
            : daysRemaining <= 7
              ? 'HIGH'
              : 'MEDIUM';

        await this.prisma.renewalTask.upsert({
          where: {
            policyId_offsetDays: {
              policyId: policy.id,
              offsetDays: CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
            },
          },
          update: {
            dueDate: canonicalDates.agentFollowUpDeadline,
            priority: taskPriority,
          },
          create: {
            policyId: policy.id,
            offsetDays: CANONICAL_RENEWAL_TASK_OFFSET_DAYS,
            agentId: policy.createdById,
            dueDate: canonicalDates.agentFollowUpDeadline,
            status: 'PENDING',
            priority: taskPriority,
          },
        });
      }

      // R-08/R-09 FIX: Upsert durable RenewalJob rows driven strictly by per-product RenewalConfiguration
      for (const offset of config.reminderOffsets) {
        const dates = resolveRenewalDates(policy, offset);
        await this.prisma.renewalJob.upsert({
          where: {
            policyId_renewalCycle_offsetDays: {
              policyId: policy.id,
              renewalCycle,
              offsetDays: offset,
            },
          },
          create: {
            policyId: policy.id,
            renewalCycle,
            offsetDays: offset,
            scheduledFor: dates.reminderDispatchDate,
            status: RenewalJobStatus.PENDING,
          },
          update: {
            scheduledFor: dates.reminderDispatchDate,
          },
        });
      }
    }

    // 3. R-09/R-10/R-11 FIX: Dispatch BullMQ jobs STRICTLY from persisted due durable RenewalJob records.
    //    Only PENDING or RETRYING (whose nextRetryAt has arrived) are eligible — never COMPLETED or DEAD_LETTER.
    const dueJobs = await this.prisma.renewalJob.findMany({
      where: {
        OR: [
          {
            status: RenewalJobStatus.PENDING,
            scheduledFor: { lte: now },
          },
          {
            status: RenewalJobStatus.RETRYING,
            OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }],
          },
        ],
        policy: {
          companyId,
          deletedAt: null,
          status: { in: [PolicyStatus.ACTIVE, PolicyStatus.PENDING_RENEWAL] },
        },
      },
      include: {
        policy: {
          select: {
            id: true,
            policyNumber: true,
            expiryDate: true,
            odExpiryDate: true,
            tpExpiryDate: true,
            policyType: true,
            contactId: true,
            createdById: true,
            quotation: { select: { productType: true, policyType: true, healthCaseId: true, lifeCaseId: true } },
          },
        },
      },
      orderBy: { scheduledFor: 'asc' },
    });

    let queued = 0;
    for (const durableJob of dueJobs) {
      const resolvedExpiry = resolveEffectiveRenewalExpiry(durableJob.policy);
      const jobId = `renewal-${durableJob.policyId}-${durableJob.renewalCycle}-${durableJob.offsetDays}`;
      const idempotencyKey = buildRenewalIdempotencyKey(
        durableJob.policyId,
        durableJob.renewalCycle,
        durableJob.offsetDays,
      );

      await this.renewalQueue.add(
        'send-renewal-reminder',
        {
          renewalJobId: durableJob.id,
          renewalCycle: durableJob.renewalCycle,
          idempotencyKey,
          policyId: durableJob.policyId,
          policyNumber: durableJob.policy.policyNumber,
          expiryDate: resolvedExpiry.effectiveExpiryDate,
          expiryComponent: resolvedExpiry.component,
          reminderDispatchDate: durableJob.scheduledFor,
          customerId: durableJob.policy.contactId,
          agentId: durableJob.policy.createdById,
          daysBefore: durableJob.offsetDays,
          offsetDays: durableJob.offsetDays,
          companyId,
        },
        {
          jobId,
          ...RENEWAL_JOB_DEFAULT_OPTIONS,
        },
      );

      await this.prisma.renewalJob.update({
        where: { id: durableJob.id },
        data: {
          status: RenewalJobStatus.PROCESSING,
          attempts: { increment: 1 },
          lastAttemptAt: now,
          providerJobId: jobId,
        },
      });

      queued++;
    }

    return queued;
  }
}
