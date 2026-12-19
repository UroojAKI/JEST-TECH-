import { Injectable, Logger, Optional } from '@nestjs/common';
import { Job } from 'bullmq';
import { PrismaService } from '../../../../database/prisma.service';
import { NotificationType, NotificationPriority } from '@prisma/client';
import { EmailProvider } from '../../notifications/providers/email.provider';
import {
  buildRenewalIdempotencyKey,
  resolveEffectiveRenewalExpiry,
  resolveRenewalLifecycleState,
} from '../../../policies/utils/renewal-record-resolver';

@Injectable()
export class RenewalWorker {
  private readonly logger = new Logger(RenewalWorker.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly emailProvider?: EmailProvider,
  ) {}

  async process(job: Job): Promise<any> {
    const { renewalJobId, renewalCycle, policyId, offsetDays, policyNumber } =
      job.data || {};
    this.logger.log(
      `Processing Renewal job ${job.id} for policy ${policyNumber || policyId} (offset: ${offsetDays ?? 'N/A'} days)`,
    );

    if (!this.prisma || !policyId) {
      this.logger.warn(
        `[RenewalWorker] Missing PrismaService or policyId in job data.`,
      );
      return { skipped: true, reason: 'INVALID_JOB_DATA' };
    }

    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
      include: { contact: true, quotation: true },
    });

    if (!policy) {
      this.logger.warn(
        `[RenewalWorker] Policy ${policyId} not found in database.`,
      );
      return { skipped: true, reason: 'POLICY_NOT_FOUND' };
    }

    const days = offsetDays !== undefined ? Number(offsetDays) : 30;
    const resolvedExpiry = resolveEffectiveRenewalExpiry(policy);
    const expiryStr =
      resolvedExpiry.component !== 'FALLBACK_NOW'
        ? resolvedExpiry.effectiveExpiryDate.toLocaleDateString('en-IN')
        : 'Not recorded';
    const lifecycle = resolveRenewalLifecycleState(days);
    const idempotencyKey = buildRenewalIdempotencyKey(
      policy.id,
      renewalCycle ?? resolvedExpiry.effectiveExpiryDate.getFullYear(),
      days,
    );

    // 1. In-app notification for assigned agent / creator (R-12 aligned copy)
    const targetUserId = policy.quotation?.createdById || policy.createdById;
    if (targetUserId) {
      await this.prisma.notification.create({
        data: {
          title: `Policy Renewal Alert: ${policy.policyNumber} (${lifecycle.label})`,
          message: lifecycle.isLapsed
            ? `Policy ${policy.policyNumber} lapsed after its grace period (expiry: ${expiryStr}). Inspection and renewal required.`
            : lifecycle.isWithinGracePeriod
              ? `Policy ${policy.policyNumber} is in grace period (${lifecycle.label}, expiry: ${expiryStr}). Follow up urgently.`
              : lifecycle.stage === 'DUE_TODAY'
                ? `Policy ${policy.policyNumber} expires TODAY (${expiryStr}). Follow up immediately.`
                : `Policy ${policy.policyNumber} expires in ${days} days on ${expiryStr}. Follow up with customer.`,
          type:
            days <= 0
              ? NotificationType.SYSTEM
              : days <= 20
                ? NotificationType.POLICY_RENEWAL_20
                : days <= 30
                  ? NotificationType.POLICY_RENEWAL_30
                  : NotificationType.POLICY_RENEWAL_45,
          priority:
            days <= 7
              ? NotificationPriority.CRITICAL
              : NotificationPriority.HIGH,
          userId: targetUserId,
          entityId: policy.id,
          entityType: 'POLICY',
          actionUrl: `/renewals?policyId=${policy.id}`,
        },
      });
    }

    // 2. R-13 FIX: Actually invoke EmailProvider when available; never fabricate SENT or check dead SMTP/SES env vars.
    let deliveryStatus: 'SENT' | 'NOT_CONFIGURED' | 'FAILED' = 'NOT_CONFIGURED';
    let provider = 'NOT_CONFIGURED';
    let providerMessageId = idempotencyKey;

    if (policy.contactId) {
      const subject = `Policy Renewal Notice (${lifecycle.label}) - ${policy.policyNumber}`;
      const messageBody = lifecycle.isLapsed
        ? `Dear Customer, your insurance policy ${policy.policyNumber} expired on ${expiryStr} and has lapsed after the ${lifecycle.gracePeriodDays}-day grace period.`
        : lifecycle.isWithinGracePeriod
          ? `Dear Customer, your insurance policy ${policy.policyNumber} is in its grace period (${lifecycle.label}, expiry: ${expiryStr}). Renew promptly to avoid lapse.`
          : lifecycle.stage === 'DUE_TODAY'
            ? `Dear Customer, your insurance policy ${policy.policyNumber} expires TODAY (${expiryStr}). Please renew now for uninterrupted coverage.`
            : `Dear Customer, your insurance policy ${policy.policyNumber} expires on ${expiryStr}. Please renew promptly to ensure continuous coverage.`;

      if (this.emailProvider && policy.contact?.email) {
        provider = 'SENDGRID';
        const res = await this.emailProvider.send({
          to: policy.contact.email,
          recipientName: `${policy.contact.firstName || ''} ${policy.contact.lastName || ''}`.trim() || undefined,
          title: subject,
          message: messageBody,
          actionUrl: `/renewals?policyId=${policy.id}`,
        });
        deliveryStatus = res.status;
        if (res.providerMessageId) providerMessageId = res.providerMessageId;
      }

      await this.prisma.communicationLog.create({
        data: {
          channel: 'EMAIL',
          direction: 'OUTBOUND',
          status: deliveryStatus,
          contactId: policy.contactId,
          entityType: 'POLICY',
          entityId: policy.id,
          provider,
          providerMessageId,
          subject,
          messagePreview: messageBody.slice(0, 100),
          messageBody,
        },
      });
    }

    // 3. R-09 FIX: Mark durable RenewalJob record as COMPLETED scoped by renewalJobId or renewalCycle
    await this.prisma.renewalJob.updateMany({
      where: renewalJobId
        ? {
            id: renewalJobId,
            status: { in: ['PENDING', 'PROCESSING', 'RETRYING'] },
          }
        : {
            policyId: policy.id,
            offsetDays: days,
            ...(renewalCycle !== undefined && renewalCycle !== null
              ? { renewalCycle: Number(renewalCycle) }
              : {}),
            status: { in: ['PENDING', 'PROCESSING', 'RETRYING'] },
          },
      data: {
        status: 'COMPLETED',
        lastAttemptAt: new Date(),
        providerJobId: job.id?.toString(),
      },
    });

    return {
      success: true,
      policyId: policy.id,
      policyNumber: policy.policyNumber,
      offsetDays: days,
      lifecycleStage: lifecycle.stage,
      deliveryStatus,
    };
  }
}
