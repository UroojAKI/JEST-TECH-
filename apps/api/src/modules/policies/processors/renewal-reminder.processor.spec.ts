import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { RenewalReminderProcessor } from './renewal-reminder.processor';
import { PrismaService } from '../../../database/prisma.service';
import { EmailProvider } from '../../platform/notifications/providers/email.provider';
import { SmsProvider } from '../../platform/notifications/providers/sms.provider';
import { WhatsAppProvider } from '../../platform/notifications/providers/whatsapp.provider';
import {
  NotificationType,
  NotificationPriority,
  PolicyStatus,
  RenewalJobStatus,
} from '@prisma/client';

describe('RenewalReminderProcessor (R-10, R-11, R-12, R-13)', () => {
  let processor: RenewalReminderProcessor;
  let prisma: any;
  let emailProvider: any;
  let smsProvider: any;
  let whatsappProvider: any;
  let dlqQueue: any;

  beforeEach(async () => {
    prisma = {
      auditLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      notification: {
        create: jest.fn(),
      },
      contact: {
        findUnique: jest.fn(),
      },
      communicationLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      policy: {
        findUnique: jest.fn().mockResolvedValue({ companyId: 'comp-1' }),
        updateMany: jest.fn(),
      },
      renewalTask: {
        updateMany: jest.fn(),
      },
      renewalJob: {
        findUnique: jest.fn().mockResolvedValue({ status: RenewalJobStatus.PROCESSING }),
        updateMany: jest.fn(),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }]),
      },
    };

    emailProvider = {
      send: jest.fn().mockResolvedValue({
        success: true,
        status: 'SENT',
        providerMessageId: 'sg-msg-123',
      }),
    };

    smsProvider = {
      send: jest.fn().mockResolvedValue({
        success: false,
        status: 'NOT_CONFIGURED',
        failureReason: 'SMS transport not implemented',
      }),
    };

    whatsappProvider = {
      send: jest.fn().mockResolvedValue({
        success: false,
        status: 'NOT_CONFIGURED',
        failureReason: 'WhatsApp transport not implemented',
      }),
    };

    dlqQueue = {
      add: jest.fn().mockResolvedValue({ id: 'dlq-1' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RenewalReminderProcessor,
        { provide: PrismaService, useValue: prisma },
        { provide: EmailProvider, useValue: emailProvider },
        { provide: SmsProvider, useValue: smsProvider },
        { provide: WhatsAppProvider, useValue: whatsappProvider },
        { provide: getQueueToken('renewal-reminders-dlq'), useValue: dlqQueue },
      ],
    }).compile();

    processor = module.get<RenewalReminderProcessor>(RenewalReminderProcessor);
  });

  const mockJob = (daysBefore: number, policyId = 'pol-101') => ({
    id: `job-${daysBefore}`,
    name: 'send-renewal-reminder',
    data: {
      renewalJobId: `rj-${daysBefore}`,
      renewalCycle: 2026,
      policyId,
      policyNumber: 'POL-MTR-2026-001',
      expiryDate: new Date('2026-10-01'),
      customerId: 'cust-1',
      agentId: 'agent-1',
      daysBefore,
      companyId: 'comp-1',
    },
  });

  it('invokes EmailProvider and records honest SENT status with SendGrid message id (R-13)', async () => {
    prisma.contact.findUnique.mockResolvedValue({
      id: 'cust-1',
      firstName: 'Rajesh',
      lastName: 'Kumar',
      email: 'rajesh@example.com',
      phone: '9876543210',
    });

    const result = await processor.process(mockJob(45) as any);

    expect(result.success).toBe(true);
    expect(result.deliveryStatus).toBe('SENT');
    expect(emailProvider.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'rajesh@example.com',
      }),
    );
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: NotificationType.POLICY_RENEWAL_45,
        priority: NotificationPriority.MEDIUM,
        userId: 'agent-1',
        actionUrl: '/renewals?policyId=pol-101',
      }),
    });
    expect(prisma.communicationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        channel: 'EMAIL',
        status: 'SENT',
        provider: 'SENDGRID',
        providerMessageId: 'sg-msg-123',
      }),
    });
    // SMS/WhatsApp honestly recorded as NOT_CONFIGURED
    expect(prisma.communicationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        channel: 'SMS',
        status: 'NOT_CONFIGURED',
      }),
    });
    expect(prisma.communicationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        channel: 'WHATSAPP',
        status: 'NOT_CONFIGURED',
      }),
    });
  });

  it('treats daysBefore=0 as DUE TODAY and keeps policy in PENDING_RENEWAL (R-12)', async () => {
    prisma.contact.findUnique.mockResolvedValue({
      id: 'cust-1',
      firstName: 'Anita',
      email: 'anita@example.com',
    });

    const res = await processor.process(mockJob(0) as any);
    expect(res.lifecycleStage).toBe('DUE_TODAY');
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: expect.stringContaining('DUE TODAY'),
        message: expect.stringContaining('expires TODAY'),
      }),
    });
    expect(prisma.policy.updateMany).toHaveBeenCalledWith({
      where: { id: 'pol-101', status: PolicyStatus.ACTIVE, companyId: 'comp-1' },
      data: { status: PolicyStatus.PENDING_RENEWAL },
    });
  });

  it('keeps daysBefore=-1 in 15-day GRACE_PERIOD (PENDING_RENEWAL) and lapses only at daysBefore=-16 (R-12)', async () => {
    prisma.contact.findUnique.mockResolvedValue({
      id: 'cust-1',
      firstName: 'Vikram',
      email: 'vikram@example.com',
    });

    const graceRes = await processor.process(mockJob(-1) as any);
    expect(graceRes.lifecycleStage).toBe('GRACE_PERIOD');
    expect(prisma.policy.updateMany).toHaveBeenCalledWith({
      where: { id: 'pol-101', status: PolicyStatus.ACTIVE, companyId: 'comp-1' },
      data: { status: PolicyStatus.PENDING_RENEWAL },
    });
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        title: expect.stringContaining('GRACE PERIOD'),
      }),
    });

    prisma.policy.updateMany.mockClear();
    const lapsedRes = await processor.process(mockJob(-16) as any);
    expect(lapsedRes.lifecycleStage).toBe('LAPSED');
    expect(prisma.policy.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'pol-101',
        status: { in: [PolicyStatus.ACTIVE, PolicyStatus.PENDING_RENEWAL] },
        companyId: 'comp-1',
      },
      data: { status: PolicyStatus.LAPSED },
    });
  });

  it('skips duplicate reminders via completed RenewalJob, idempotencyKey, and 24h AuditLog (R-11)', async () => {
    // 1. Completed durable RenewalJob
    prisma.renewalJob.findUnique.mockResolvedValueOnce({ status: RenewalJobStatus.COMPLETED });
    const completedRes = await processor.process(mockJob(15) as any);
    expect(completedRes.skipped).toBe(true);
    expect(completedRes.reason).toBe('ALREADY_COMPLETED');

    // 2. Existing SENT CommunicationLog with identical idempotency key
    prisma.communicationLog.findFirst.mockResolvedValueOnce({ id: 'cl-1', status: 'SENT' });
    const keyRes = await processor.process(mockJob(15) as any);
    expect(keyRes.skipped).toBe(true);
    expect(keyRes.reason).toBe('DUPLICATE_IDEMPOTENCY_KEY');

    // 3. 24-hour audit log guard
    prisma.auditLog.findFirst.mockResolvedValueOnce({
      id: 'audit-1',
      newValue: { daysBefore: 15 },
    });
    const auditRes = await processor.process(mockJob(15) as any);
    expect(auditRes.skipped).toBe(true);
    expect(auditRes.reason).toBe('DUPLICATE_24H');
    expect(emailProvider.send).not.toHaveBeenCalled();
  });

  it('throws on transient SendGrid failure to trigger BullMQ retry and dead-letters after 3 attempts (R-10)', async () => {
    prisma.contact.findUnique.mockResolvedValue({
      id: 'cust-1',
      firstName: 'Meera',
      email: 'meera@example.com',
    });
    emailProvider.send.mockResolvedValueOnce({
      success: false,
      status: 'FAILED',
      failureReason: 'SendGrid rejected the message (HTTP 503)',
    });

    await expect(processor.process(mockJob(7) as any)).rejects.toThrow(
      /Renewal email delivery failed/,
    );

    // Retry attempt 1/3 -> RETRYING with exponential backoff
    await processor.onFailed(
      { ...mockJob(7), attemptsMade: 1, opts: { attempts: 3 } } as any,
      new Error('HTTP 503'),
    );
    expect(prisma.renewalJob.updateMany).toHaveBeenCalledWith({
      where: { id: 'rj-7' },
      data: expect.objectContaining({
        status: RenewalJobStatus.RETRYING,
        attempts: 1,
        nextRetryAt: expect.any(Date),
      }),
    });
    expect(dlqQueue.add).not.toHaveBeenCalled();

    // Exhausted attempt 3/3 -> DEAD_LETTER + DLQ queue + admin alert
    await processor.onFailed(
      { ...mockJob(7), attemptsMade: 3, opts: { attempts: 3 } } as any,
      new Error('HTTP 503'),
    );
    expect(prisma.renewalJob.updateMany).toHaveBeenCalledWith({
      where: { id: 'rj-7' },
      data: expect.objectContaining({
        status: RenewalJobStatus.DEAD_LETTER,
        attempts: 3,
        deadLetteredAt: expect.any(Date),
      }),
    });
    expect(dlqQueue.add).toHaveBeenCalledWith(
      'dead-letter-renewal-reminder',
      expect.objectContaining({
        renewalJobId: 'rj-7',
        attemptsMade: 3,
        maxAttempts: 3,
      }),
    );
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'admin-1',
        priority: NotificationPriority.CRITICAL,
        title: expect.stringContaining('DLQ Alert'),
      }),
    });
  });
});
