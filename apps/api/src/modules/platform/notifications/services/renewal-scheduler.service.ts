import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from '../../../../database/prisma.service';
import { NotificationDispatcher } from './notification-dispatcher.service';
import {
  NotificationPriority,
  PolicyStatus,
  RenewalTaskStatus,
  RoleType,
} from '@prisma/client';
import {
  resolveRenewalConfiguration,
  resolveRenewalDates,
} from '../../../policies/utils/renewal-record-resolver';

@Injectable()
export class RenewalScheduler {
  private readonly logger = new Logger(RenewalScheduler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  // Manual or delegated execution (authoritative daily cron runs via RenewalSchedulerCron)
  async handleRenewalReminders() {
    this.logger.log('Starting daily policy renewals expiry scan...');
    // Run catch-up scheduler with config-driven offsets
    await this.runRenewalScheduler();

    // Escalate overdue pending tasks
    await this.handleEscalations();

    this.logger.log('Daily renewals check finished.');
  }

  async runRenewalScheduler() {
    const baseConfig = await resolveRenewalConfiguration(this.prisma);
    const lookAheadDays = baseConfig.lookAheadDays;

    const now = new Date();
    const lookAheadDate = new Date(now);
    lookAheadDate.setDate(lookAheadDate.getDate() + lookAheadDays);

    // Catch-up query: get ALL active policies expiring within the window across coverage components
    const policies = await this.prisma.policy.findMany({
      where: {
        status: PolicyStatus.ACTIVE,
        OR: [
          { expiryDate: { gte: now, lte: lookAheadDate } },
          { odExpiryDate: { gte: now, lte: lookAheadDate } },
          { tpExpiryDate: { gte: now, lte: lookAheadDate } },
        ],
        deletedAt: null,
      },
      include: { contact: true },
    });

    let tasksCreated = 0;
    for (const policy of policies) {
      const policyConfig = await resolveRenewalConfiguration(this.prisma, policy);
      const reminderOffsets = policyConfig.reminderOffsets;
      for (const offset of reminderOffsets) {
        // R-05/R-06 FIX: Use canonical expiry resolver; RenewalTask.dueDate is strictly
        // the agentFollowUpDeadline (== effective policy expiry), NOT expiry - offset.
        const dates = resolveRenewalDates(policy, offset);

        // Deterministic unique check on [policyId, offsetDays]
        const existing = await this.prisma.renewalTask.findUnique({
          where: {
            policyId_offsetDays: {
              policyId: policy.id,
              offsetDays: offset,
            },
          },
        });

        if (!existing) {
          // Find the assigned agent — use createdById or a default assignment logic
          const agentId = policy.createdById;
          if (!agentId) continue;

          await this.prisma.renewalTask.create({
            data: {
              policyId: policy.id,
              agentId,
              dueDate: dates.agentFollowUpDeadline,
              offsetDays: offset,
              status: RenewalTaskStatus.PENDING,
              priority:
                offset <= 0
                  ? NotificationPriority.CRITICAL
                  : offset <= 7
                    ? NotificationPriority.HIGH
                    : NotificationPriority.MEDIUM,
            },
          });
          tasksCreated++;
        }
      }
    }
    this.logger.log(
      `Renewal scheduler: ${tasksCreated} new tasks created across ${policies.length} expiring policies.`,
    );
  }

  async handleEscalations() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const overdueTasks = await this.prisma.renewalTask.findMany({
      where: {
        status: RenewalTaskStatus.PENDING,
        dueDate: { lt: today },
      },
      include: {
        policy: { include: { contact: true } },
        agent: { include: { manager: true } },
      },
    });

    for (const task of overdueTasks) {
      // Find the manager to escalate to, fallback to system admin
      const escalateToId =
        task.agent?.managerId || (await this.getDefaultAgentId());
      if (!escalateToId) continue;

      await this.dispatcher.dispatch({
        userId: escalateToId,
        type: 'POLICY_RENEWAL_30', // Escalation reuses renewal notification type
        priority: 'HIGH',
        title: `URGENT: Overdue Renewal Escalation`,
        message: `Agent ${task.agent?.firstName} has an overdue renewal for Policy ${task.policy?.policyNumber}. Please review immediately.`,
        entityId: task.policyId,
        entityType: 'POLICY',
        actionUrl: `/policies/${task.policyId}`,
      });

      // Update task priority to high
      await this.prisma.renewalTask.update({
        where: { id: task.id },
        data: { priority: 'HIGH' },
      });
    }

    if (overdueTasks.length > 0) {
      this.logger.warn(
        `Escalated ${overdueTasks.length} overdue renewal tasks.`,
      );
    }
  }

  private async getDefaultAgentId(): Promise<string | null> {
    const user = await this.prisma.user.findFirst({
      where: {
        deletedAt: null,
        role: { type: RoleType.ADMIN },
      },
      orderBy: { createdAt: 'asc' },
    });
    return user ? user.id : null;
  }
}
