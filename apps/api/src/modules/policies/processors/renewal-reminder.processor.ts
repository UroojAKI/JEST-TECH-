import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import {
  NotificationType,
  NotificationPriority,
  PolicyStatus,
  RenewalJobStatus,
} from '@prisma/client';
import { EmailProvider } from '../../platform/notifications/providers/email.provider';
import { SmsProvider } from '../../platform/notifications/providers/sms.provider';
import { WhatsAppProvider } from '../../platform/notifications/providers/whatsapp.provider';
import {
  RENEWAL_GRACE_PERIOD_DAYS,
  RENEWAL_REMINDER_MAX_ATTEMPTS,
  buildRenewalIdempotencyKey,
  resolveRenewalLifecycleState,
} from '../utils/renewal-record-resolver';

@Processor('renewal-reminders')
@Injectable()
export class RenewalReminderProcessor extends WorkerHost {
  private readonly logger = new Logger(RenewalReminderProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly emailProvider?: EmailProvider,
    @Optional() private readonly smsProvider?: SmsProvider,
    @Optional() private readonly whatsappProvider?: WhatsAppProvider,
    @Optional()
    @InjectQueue('renewal-reminders-dlq')
    private readonly dlqQueue?: Queue,
  ) {
    super();
  }

  async process(job: Job<any, any, string>): Promise<any> {
    if (job.name !== 'send-renewal-reminder') return;

    const {
      renewalJobId,
      renewalCycle,
      idempotencyKey: providedKey,
      policyId,
      policyNumber,
      expiryDate,
      customerId,
      agentId,
      daysBefore,
      companyId,
      gracePeriodDays,
    } = job.data;

    const resolvedCycle =
      renewalCycle !== undefined && renewalCycle !== null
        ? Number(renewalCycle)
        : expiryDate && !Number.isNaN(new Date(expiryDate).getTime())
          ? new Date(expiryDate).getFullYear()
          : undefined;
    const idempotencyKey =
      providedKey || buildRenewalIdempotencyKey(policyId, resolvedCycle, daysBefore);

    this.logger.log(
      `Processing renewal reminder for policy ${policyNumber}, offset: ${daysBefore} days (key: ${idempotencyKey})`,
    );

    // 1. R-11 FIX: Durable idempotency guard (RenewalJob completion -> CommunicationLog key -> 24h AuditLog)
    if (renewalJobId && typeof this.prisma.renewalJob?.findUnique === 'function') {
      const durable = await this.prisma.renewalJob.findUnique({
        where: { id: renewalJobId },
        select: { status: true },
      });
      if (durable?.status === RenewalJobStatus.COMPLETED) {
        this.logger.warn(
          `Skipping already completed RenewalJob ${renewalJobId} (${idempotencyKey})`,
        );
        return { skipped: true, reason: 'ALREADY_COMPLETED', idempotencyKey };
      }
      if (durable?.status === RenewalJobStatus.DEAD_LETTER) {
        return { skipped: true, reason: 'DEAD_LETTERED', idempotencyKey };
      }
    }

    if (typeof this.prisma.communicationLog?.findFirst === 'function') {
      const alreadyLogged = await this.prisma.communicationLog.findFirst({
        where: { providerMessageId: idempotencyKey },
        select: { id: true, status: true },
      });
      if (alreadyLogged?.status === 'SENT') {
        this.logger.warn(
          `Skipping duplicate SENT reminder for idempotency key ${idempotencyKey}`,
        );
        return { skipped: true, reason: 'DUPLICATE_IDEMPOTENCY_KEY', idempotencyKey };
      }
    }

    // Legacy 24-hour anti-spam check
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const recentReminder = await this.prisma.auditLog.findFirst({
      where: {
        entity: 'POLICY_RENEWAL_REMINDER',
        entityId: policyId,
        createdAt: { gte: oneDayAgo },
      },
    });

    if (
      recentReminder &&
      ((recentReminder.newValue as any)?.idempotencyKey === idempotencyKey ||
        (recentReminder.newValue as any)?.daysBefore === daysBefore)
    ) {
      this.logger.warn(
        `Skipping duplicate renewal reminder for policy ${policyNumber} (offset ${daysBefore}d already sent within 24h)`,
      );
      return { skipped: true, reason: 'DUPLICATE_24H', idempotencyKey };
    }

    // 2. R-12 FIX: Canonical lifecycle state machine with 15-day grace period
    const lifecycle = resolveRenewalLifecycleState(
      Number(daysBefore),
      gracePeriodDays ?? RENEWAL_GRACE_PERIOD_DAYS,
    );

    let notifType: NotificationType = NotificationType.SYSTEM;
    if (daysBefore === 45) notifType = NotificationType.POLICY_RENEWAL_45;
    else if (daysBefore === 30) notifType = NotificationType.POLICY_RENEWAL_30;
    else if (daysBefore <= 20 && daysBefore > 0)
      notifType = NotificationType.POLICY_RENEWAL_20;

    let priority: NotificationPriority = NotificationPriority.MEDIUM;
    if (lifecycle.isLapsed || lifecycle.isWithinGracePeriod || daysBefore <= 7) {
      priority = NotificationPriority.CRITICAL;
    } else if (daysBefore <= 30) {
      priority = NotificationPriority.HIGH;
    }

    const formattedExpiry = new Date(expiryDate).toLocaleDateString('en-IN');

    // 3. Create In-App Notification for Agent (aligned with lifecycle copy!)
    const agentMessage = lifecycle.isLapsed
      ? `Policy ${policyNumber} lapsed after its ${lifecycle.gracePeriodDays}-day grace period (expiry: ${formattedExpiry}). Inspection is required upon renewal.`
      : lifecycle.isWithinGracePeriod
        ? `Policy ${policyNumber} is in grace period (${lifecycle.label}, expiry: ${formattedExpiry}). ${lifecycle.graceDaysRemaining} day(s) remaining before lapse.`
        : lifecycle.stage === 'DUE_TODAY'
          ? `Policy ${policyNumber} expires TODAY (${formattedExpiry}). Follow up immediately to prevent entering grace period.`
          : `Policy ${policyNumber} is expiring in ${daysBefore} days on ${formattedExpiry}. Contact customer to secure renewal.`;

    if (agentId) {
      await this.prisma.notification.create({
        data: {
          title: `Renewal Alert: ${policyNumber} (${lifecycle.label})`,
          message: agentMessage,
          type: notifType,
          priority,
          userId: agentId,
          entityId: policyId,
          entityType: 'POLICY',
          actionUrl: `/renewals?policyId=${policyId}`,
        },
      });
    }

    // 4. R-13 FIX: Invoke actual notification adapter(s) and record honest delivery status
    let deliveryStatus: 'SENT' | 'NOT_CONFIGURED' | 'FAILED' = 'NOT_CONFIGURED';
    let providerName = 'NOT_CONFIGURED';
    let providerMessageId = idempotencyKey;
    let deliveryFailureReason: string | undefined;

    if (customerId) {
      const contact = await this.prisma.contact.findUnique({
        where: { id: customerId },
      });

      if (contact) {
        const customerName =
          `${contact.firstName || ''} ${contact.lastName || ''}`.trim() ||
          'Policyholder';
        const messageBody = lifecycle.isLapsed
          ? `Dear ${customerName}, your insurance policy ${policyNumber} expired on ${formattedExpiry} and has lapsed after the ${lifecycle.gracePeriodDays}-day grace period. Please contact us immediately for inspection and fresh coverage.`
          : lifecycle.isWithinGracePeriod
            ? `Dear ${customerName}, your insurance policy ${policyNumber} expired on ${formattedExpiry} and is currently in its grace period (${lifecycle.label}). Renew within ${lifecycle.graceDaysRemaining} day(s) to avoid lapse.`
            : lifecycle.stage === 'DUE_TODAY'
              ? `Dear ${customerName}, your insurance policy ${policyNumber} is due for renewal TODAY (${formattedExpiry}). Renew now to maintain uninterrupted coverage.`
              : `Dear ${customerName}, your insurance policy ${policyNumber} is due for renewal on ${formattedExpiry} (${daysBefore} days remaining). Renew early to maintain continuity.`;

        const subject = `Policy Renewal Notice (${lifecycle.label}) - ${policyNumber}`;

        if (this.emailProvider) {
          providerName = 'SENDGRID';
          if (contact.email) {
            const emailRes = await this.emailProvider.send({
              to: contact.email,
              recipientName: customerName,
              title: subject,
              message: messageBody,
              actionUrl: `/renewals?policyId=${policyId}`,
            });
            deliveryStatus = emailRes.status;
            if (emailRes.providerMessageId) {
              providerMessageId = emailRes.providerMessageId;
            }
            deliveryFailureReason = emailRes.failureReason;
          } else {
            deliveryStatus = 'FAILED';
            deliveryFailureReason = 'Contact has no email address recorded';
          }
        } else {
          deliveryStatus = 'NOT_CONFIGURED';
          providerName = 'EMAIL_PROVIDER_UNAVAILABLE';
          deliveryFailureReason = 'EmailProvider adapter is not injected';
        }

        await this.prisma.communicationLog.create({
          data: {
            channel: 'EMAIL',
            direction: 'OUTBOUND',
            status: deliveryStatus,
            contactId: customerId,
            entityType: 'POLICY',
            entityId: policyId,
            provider: providerName,
            providerMessageId,
            subject,
            messagePreview: messageBody.slice(0, 100),
            messageBody,
          },
        });

        // Also record honest SMS/WhatsApp provider attempt status when adapters exist and numbers are on file
        if (this.smsProvider && contact.phone) {
          const smsRes = await this.smsProvider.send({
            to: contact.phone,
            recipientName: customerName,
            title: subject,
            message: messageBody,
          });
          await this.prisma.communicationLog.create({
            data: {
              channel: 'SMS',
              direction: 'OUTBOUND',
              status: smsRes.status,
              contactId: customerId,
              entityType: 'POLICY',
              entityId: policyId,
              provider: 'SMS_GATEWAY',
              providerMessageId: smsRes.providerMessageId || `${idempotencyKey}:sms`,
              subject,
              messagePreview: messageBody.slice(0, 100),
              messageBody,
            },
          });
        }

        if (this.whatsappProvider && (contact.whatsappNumber || contact.phone)) {
          const waRes = await this.whatsappProvider.send({
            to: (contact.whatsappNumber || contact.phone)!,
            recipientName: customerName,
            title: subject,
            message: messageBody,
          });
          await this.prisma.communicationLog.create({
            data: {
              channel: 'WHATSAPP',
              direction: 'OUTBOUND',
              status: waRes.status,
              contactId: customerId,
              entityType: 'POLICY',
              entityId: policyId,
              provider: 'WHATSAPP_BUSINESS',
              providerMessageId: waRes.providerMessageId || `${idempotencyKey}:whatsapp`,
              subject,
              messagePreview: messageBody.slice(0, 100),
              messageBody,
            },
          });
        }
      }
    }

    let effectiveCompanyId = companyId;
    if (!effectiveCompanyId && typeof this.prisma.policy?.findUnique === 'function') {
      const pol = await this.prisma.policy.findUnique({
        where: { id: policyId },
        select: { companyId: true },
      });
      effectiveCompanyId = pol?.companyId;
    }

    // 5. R-12 FIX: Lifecycle status transitions strictly match grace-period rules
    if (lifecycle.targetPolicyStatus === 'PENDING_RENEWAL') {
      await this.prisma.policy.updateMany({
        where: {
          id: policyId,
          status: PolicyStatus.ACTIVE,
          ...(effectiveCompanyId ? { companyId: effectiveCompanyId } : {}),
        },
        data: { status: PolicyStatus.PENDING_RENEWAL },
      });
    } else if (lifecycle.targetPolicyStatus === 'LAPSED') {
      await this.prisma.policy.updateMany({
        where: {
          id: policyId,
          status: { in: [PolicyStatus.ACTIVE, PolicyStatus.PENDING_RENEWAL] },
          ...(effectiveCompanyId ? { companyId: effectiveCompanyId } : {}),
        },
        data: { status: PolicyStatus.LAPSED },
      });
    }

    // 6. R-10: Throw on transient delivery failure (when provider IS configured and rejected the email)
    //    so BullMQ retries up to attempts=3 with exponential backoff and dead-letters if exhausted.
    if (
      deliveryStatus === 'FAILED' &&
      providerName === 'SENDGRID' &&
      deliveryFailureReason !== 'Contact has no email address recorded' &&
      deliveryFailureReason !== 'A valid recipient email address is required'
    ) {
      throw new Error(
        `Renewal email delivery failed for policy ${policyNumber}: ${deliveryFailureReason || 'unknown provider error'}`,
      );
    }

    // 7. Record Immutable Audit Log with idempotency key & honest delivery outcome
    await this.prisma.auditLog.create({
      data: {
        action: 'CREATE',
        entity: 'POLICY_RENEWAL_REMINDER',
        entityId: policyId,
        newValue: {
          idempotencyKey,
          daysBefore,
          renewalCycle: resolvedCycle,
          lifecycleStage: lifecycle.stage,
          policyNumber,
          expiryDate,
          deliveryStatus,
          provider: providerName,
          failureReason: deliveryFailureReason || null,
        },
        userId: agentId || 'SYSTEM',
      },
    });

    // 8. Update Renewal Task timestamp
    await this.prisma.renewalTask.updateMany({
      where: {
        policyId,
        status: 'PENDING',
        ...(effectiveCompanyId ? { policy: { companyId: effectiveCompanyId } } : {}),
      },
      data: { updatedAt: new Date() },
    });

    // 9. R-09 FIX: Update Durable RenewalJob status scoped strictly to renewalJobId or renewalCycle
    try {
      await this.prisma.renewalJob.updateMany({
        where: renewalJobId
          ? {
              id: renewalJobId,
              status: { in: ['PENDING', 'PROCESSING', 'RETRYING'] },
            }
          : {
              policyId,
              offsetDays: daysBefore,
              ...(resolvedCycle !== undefined ? { renewalCycle: resolvedCycle } : {}),
              status: { in: ['PENDING', 'PROCESSING', 'RETRYING'] },
            },
        data: {
          status: RenewalJobStatus.COMPLETED,
          lastAttemptAt: new Date(),
          providerJobId: job.id?.toString(),
          errorMessage: deliveryFailureReason || null,
        },
      });
    } catch (_err) {
      // Non-fatal: RenewalJob status update failure does not affect completed notification
    }

    return {
      success: true,
      policyNumber,
      daysBefore,
      idempotencyKey,
      lifecycleStage: lifecycle.stage,
      deliveryStatus,
      provider: providerName,
    };
  }

  /**
   * R-10: Handles BullMQ job failures — records RETRYING with exponential backoff timestamp
   * before max attempts, and escalates to DEAD_LETTER + DLQ queue + admin alert once exhausted.
   */
  @OnWorkerEvent('failed')
  async onFailed(job: Job<any, any, string> | undefined, err: Error) {
    if (!job?.data) return;
    const {
      renewalJobId,
      renewalCycle,
      policyId,
      policyNumber,
      daysBefore,
      companyId,
    } = job.data;

    const maxAttempts = job.opts?.attempts ?? RENEWAL_REMINDER_MAX_ATTEMPTS;
    const attemptsMade = job.attemptsMade ?? 1;
    const isExhausted = attemptsMade >= maxAttempts;
    const errorMessage = err?.message || 'Unknown renewal reminder failure';
    const now = new Date();

    const whereClause = renewalJobId
      ? { id: renewalJobId }
      : {
          policyId,
          offsetDays: daysBefore,
          ...(renewalCycle !== undefined && renewalCycle !== null
            ? { renewalCycle: Number(renewalCycle) }
            : {}),
        };

    if (typeof this.prisma.renewalJob?.updateMany === 'function') {
      await this.prisma.renewalJob.updateMany({
        where: whereClause,
        data: isExhausted
          ? {
              status: RenewalJobStatus.DEAD_LETTER,
              attempts: attemptsMade,
              lastAttemptAt: now,
              deadLetteredAt: now,
              errorMessage,
            }
          : {
              status: RenewalJobStatus.RETRYING,
              attempts: attemptsMade,
              lastAttemptAt: now,
              nextRetryAt: new Date(
                now.getTime() + 5000 * Math.pow(2, Math.max(0, attemptsMade - 1)),
              ),
              errorMessage,
            },
      });
    }

    if (!isExhausted) return;

    this.logger.error(
      `[DLQ] Renewal reminder exhausted ${attemptsMade}/${maxAttempts} attempts for policy ${policyNumber} (offset ${daysBefore}d): ${errorMessage}`,
    );

    if (this.dlqQueue && typeof this.dlqQueue.add === 'function') {
      await this.dlqQueue.add('dead-letter-renewal-reminder', {
        ...job.data,
        originalJobId: job.id,
        attemptsMade,
        maxAttempts,
        errorMessage,
        deadLetteredAt: now.toISOString(),
      });
    }

    if (typeof this.prisma.auditLog?.create === 'function') {
      await this.prisma.auditLog.create({
        data: {
          action: 'UPDATE',
          entity: 'RENEWAL_JOB_DEAD_LETTER',
          entityId: policyId || String(renewalJobId || 'unknown'),
          newValue: {
            renewalJobId: renewalJobId || null,
            renewalCycle: renewalCycle ?? null,
            offsetDays: daysBefore,
            policyNumber,
            attemptsMade,
            maxAttempts,
            errorMessage,
          },
          userId: 'SYSTEM',
        },
      });
    }

    // Alert active administrators in the company
    if (typeof this.prisma.user?.findMany === 'function') {
      const admins = await this.prisma.user.findMany({
        where: {
          role: { type: 'ADMIN' },
          status: 'ACTIVE',
          ...(companyId ? { companyId } : {}),
        },
        select: { id: true },
      });

      for (const admin of admins) {
        await this.prisma.notification.create({
          data: {
            title: `DLQ Alert: Renewal reminder failed (${policyNumber})`,
            message: `Renewal reminder (offset ${daysBefore}d) failed after ${attemptsMade} attempts: ${errorMessage}`,
            type: NotificationType.SYSTEM,
            priority: NotificationPriority.CRITICAL,
            userId: admin.id,
            entityId: policyId,
            entityType: 'POLICY',
            actionUrl: `/renewals?policyId=${policyId}`,
          },
        });
      }
    }
  }
}
