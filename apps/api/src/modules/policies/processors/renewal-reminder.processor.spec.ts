import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { VOICE_DIAL_QUEUE } from '../../voice/voice.constants';
import { RenewalReminderProcessor } from './renewal-reminder.processor';
import { PrismaService } from '../../../database/prisma.service';
import {
  NotificationType,
  NotificationPriority,
  PolicyStatus,
} from '@prisma/client';

describe('RenewalReminderProcessor (Iteration 12)', () => {
  let processor: RenewalReminderProcessor;
  let prisma: any;
  let voiceQueue: { add: jest.Mock };

  beforeEach(async () => {
    prisma = {
      auditLog: {
        findFirst: jest.fn(),
        create: jest.fn(),
      },
      notification: {
        create: jest.fn(),
      },
      contact: {
        findUnique: jest.fn(),
      },
      communicationLog: {
        create: jest.fn(),
      },
      policy: {
        updateMany: jest.fn(),
      },
      renewalTask: {
        updateMany: jest.fn(),
      },
    };

    voiceQueue = { add: jest.fn().mockResolvedValue({}) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RenewalReminderProcessor,
        { provide: PrismaService, useValue: prisma },
        { provide: getQueueToken(VOICE_DIAL_QUEUE), useValue: voiceQueue },
      ],
    }).compile();

    processor = module.get<RenewalReminderProcessor>(RenewalReminderProcessor);
  });

  const mockJob = (daysBefore: number, policyId = 'pol-101') => ({
    name: 'send-renewal-reminder',
    data: {
      policyId,
      policyNumber: 'POL-MTR-2026-001',
      expiryDate: new Date('2026-10-01'),
      customerId: 'cust-1',
      agentId: 'agent-1',
      daysBefore,
    },
  });

  it('should dispatch 45-day reminder, create agent notification and customer communication log', async () => {
    prisma.auditLog.findFirst.mockResolvedValue(null); // No previous reminder within 24h
    prisma.contact.findUnique.mockResolvedValue({
      id: 'cust-1',
      firstName: 'Rajesh',
      lastName: 'Kumar',
    });

    const job = mockJob(45);
    const result = await processor.process(job as any);

    expect(result.success).toBe(true);

    // Agent Notification
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: NotificationType.POLICY_RENEWAL_45,
        priority: NotificationPriority.MEDIUM,
        userId: 'agent-1',
        actionUrl: '/renewals?policyId=pol-101',
      }),
    });

    // Customer Communication Log
    expect(prisma.communicationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactId: 'cust-1',
        channel: 'EMAIL',
        direction: 'OUTBOUND',
        subject: expect.stringContaining('POL-MTR-2026-001'),
      }),
    });
  });

  it('should transition policy status to PENDING_RENEWAL when daysBefore is 30', async () => {
    prisma.auditLog.findFirst.mockResolvedValue(null);
    prisma.contact.findUnique.mockResolvedValue({
      id: 'cust-1',
      firstName: 'Anita',
    });

    const job = mockJob(30);
    await processor.process(job as any);

    expect(prisma.policy.updateMany).toHaveBeenCalledWith({
      where: { id: 'pol-101', status: PolicyStatus.ACTIVE },
      data: { status: PolicyStatus.PENDING_RENEWAL },
    });
  });

  it('should transition policy status to LAPSED when daysBefore is -1 (overdue)', async () => {
    prisma.auditLog.findFirst.mockResolvedValue(null);
    prisma.contact.findUnique.mockResolvedValue({
      id: 'cust-1',
      firstName: 'Vikram',
    });

    const job = mockJob(-1);
    await processor.process(job as any);

    expect(prisma.policy.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'pol-101',
        status: { in: [PolicyStatus.ACTIVE, PolicyStatus.PENDING_RENEWAL] },
      },
      data: { status: PolicyStatus.LAPSED },
    });
  });

  it('should skip duplicate reminder for same policy and offset within 24 hours (Anti-Spam Guard)', async () => {
    // Return an existing audit log with identical offset recorded 2 hours ago
    prisma.auditLog.findFirst.mockResolvedValue({
      id: 'audit-1',
      newValue: { daysBefore: 15 },
    });

    const job = mockJob(15);
    const result = await processor.process(job as any);

    expect(result.skipped).toBe(true);
    expect(result.reason).toBe('DUPLICATE_24H');
    expect(prisma.notification.create).not.toHaveBeenCalled();
    expect(prisma.communicationLog.create).not.toHaveBeenCalled();
  });

  describe('AI voice call hook', () => {
    const voiceJob = (daysBefore: number) => ({
      ...mockJob(daysBefore),
      data: { ...mockJob(daysBefore).data, companyId: 'company-1' },
    });

    beforeEach(() => prisma.auditLog.findFirst.mockResolvedValue(null));
    afterEach(() => delete process.env.VOICE_CALLS_ENABLED);

    it('does not queue AI calls unless VOICE_CALLS_ENABLED=true', async () => {
      const res = await processor.process(voiceJob(30) as any);
      expect(voiceQueue.add).not.toHaveBeenCalled();
      expect(res.voiceQueued).toBe(false);
    });

    it.each([30, 15, 7])('queues a deduplicated AI call at %i days when enabled', async (days) => {
      process.env.VOICE_CALLS_ENABLED = 'true';
      const res = await processor.process(voiceJob(days) as any);
      expect(voiceQueue.add).toHaveBeenCalledWith(
        'dial',
        { companyId: 'company-1', policyId: 'pol-101', campaignType: 'RENEWAL', daysBeforeExpiry: days },
        { jobId: `voice-renewal-pol-101-${days}` },
      );
      expect(res.voiceQueued).toBe(true);
    });

    it.each([45, 20, 0, -5])('does not call at %i days', async (days) => {
      process.env.VOICE_CALLS_ENABLED = 'true';
      await processor.process(voiceJob(days) as any);
      expect(voiceQueue.add).not.toHaveBeenCalled();
    });

    it('still completes the reminder if queueing the AI call fails', async () => {
      process.env.VOICE_CALLS_ENABLED = 'true';
      voiceQueue.add.mockRejectedValueOnce(new Error('redis down'));
      const res = await processor.process(voiceJob(15) as any);
      expect(res.success).toBe(true);
      expect(res.voiceQueued).toBe(false);
    });
  });
});
