import 'reflect-metadata';
import { CallSource, ConsentStatus, VoiceCallOutcome, VoiceCallStatus } from '@prisma/client';
import { VoiceEventType } from './dto/voice-event.dto';
import { VoiceEventsService } from './voice-events.service';

describe('VoiceEventsService', () => {
  let prisma: any;
  let queue: { add: jest.Mock };
  let service: VoiceEventsService;

  const call = (overrides: any = {}) => ({
    id: 'call-1',
    companyId: 'co-1',
    direction: 'OUTBOUND',
    contactId: 'contact-1',
    policyId: 'pol-1',
    campaignType: 'RENEWAL',
    daysBeforeExpiry: 15,
    status: VoiceCallStatus.IN_PROGRESS,
    outcome: null,
    answeredAt: new Date('2026-11-05T06:00:00Z'),
    agent: { userId: 'user-agent-1' },
    ...overrides,
  });

  it('refuses helpline calls (they report to InboundCallService)', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ direction: 'INBOUND', policyId: null }));
    await expect(service.handle('call-1', { type: VoiceEventType.CALL_ANSWERED } as any)).rejects.toThrow('not found');
  });

  beforeEach(() => {
    prisma = {
      voiceCall: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      voiceCallTurn: { createMany: jest.fn() },
      callLog: { create: jest.fn() },
      contactConsent: { upsert: jest.fn() },
      task: { create: jest.fn() },
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    queue = { add: jest.fn() };
    const numbering = { generateNext: jest.fn().mockResolvedValue('TSK-0001') };
    service = new VoiceEventsService(prisma, numbering as any, queue as any);
  });

  it('logs the call in the agent timeline as an AI call', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call());
    await service.handle('call-1', {
      type: VoiceEventType.CALL_ENDED,
      outcome: VoiceCallOutcome.NOT_INTERESTED,
      durationSeconds: 95,
      turns: [{ seq: 0, speaker: 'BOT', text: 'Namaste' }],
    });
    expect(prisma.callLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contactId: 'contact-1',
        source: CallSource.AI,
        voiceCallId: 'call-1',
        callOutcome: 'NOT_INTERESTED',
        durationSeconds: 95,
      }),
    });
    expect(prisma.voiceCallTurn.createMany).toHaveBeenCalledWith(
      expect.objectContaining({ skipDuplicates: true }),
    );
    expect(prisma.task.create).not.toHaveBeenCalled();
  });

  it('blocks all further calls immediately on opt-out', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call());
    await service.handle('call-1', { type: VoiceEventType.CALL_ENDED, outcome: VoiceCallOutcome.OPTED_OUT });
    expect(prisma.contactConsent.upsert).toHaveBeenCalledTimes(2);
    for (const [arg] of prisma.contactConsent.upsert.mock.calls) {
      expect(arg.create.status).toBe(ConsentStatus.REVOKED);
      expect(arg.update.status).toBe(ConsentStatus.REVOKED);
    }
  });

  it('creates a task for the assigned agent when the customer wants a callback', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call());
    await service.handle('call-1', {
      type: VoiceEventType.CALL_ENDED,
      outcome: VoiceCallOutcome.CALLBACK_SCHEDULED,
      callbackWhen: 'tomorrow evening',
    });
    const data = prisma.task.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ taskCode: 'TSK-0001', policyId: 'pol-1', assignedToId: 'user-agent-1', type: 'CALL' });
    expect(data.description).toContain('tomorrow evening');
  });

  it('keeps VERIFICATION_FAILED even if the bot reports a different outcome', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ outcome: VoiceCallOutcome.VERIFICATION_FAILED }));
    const res = await service.handle('call-1', {
      type: VoiceEventType.CALL_ENDED,
      outcome: VoiceCallOutcome.PAYMENT_LINK_REQUESTED,
    });
    expect(res).toEqual({ ok: true, outcome: VoiceCallOutcome.VERIFICATION_FAILED });
    expect(prisma.task.create).not.toHaveBeenCalled();
  });

  it('ignores events for a call that is already finished (worker retries)', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ status: VoiceCallStatus.COMPLETED }));
    const res = await service.handle('call-1', { type: VoiceEventType.CALL_ENDED, outcome: VoiceCallOutcome.OPTED_OUT });
    expect(res).toEqual({ ignored: true, status: VoiceCallStatus.COMPLETED });
    expect(prisma.callLog.create).not.toHaveBeenCalled();
  });

  it('does nothing twice when two CALL_ENDED events race', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call());
    prisma.voiceCall.updateMany.mockResolvedValue({ count: 0 }); // the other event won
    const res = await service.handle('call-1', { type: VoiceEventType.CALL_ENDED, outcome: VoiceCallOutcome.CALLBACK_SCHEDULED });
    expect(res).toEqual({ ignored: true });
    expect(prisma.callLog.create).not.toHaveBeenCalled();
    expect(prisma.task.create).not.toHaveBeenCalled();
  });

  it('saves nothing if the agent task cannot be created, so a worker retry still works', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call());
    const numbering = { generateNext: jest.fn().mockRejectedValue(new Error('sequence missing')) };
    service = new VoiceEventsService(prisma, numbering as any, queue as any);
    await expect(
      service.handle('call-1', { type: VoiceEventType.CALL_ENDED, outcome: VoiceCallOutcome.CALLBACK_SCHEDULED }),
    ).rejects.toThrow('sequence missing');
    expect(prisma.voiceCall.updateMany).not.toHaveBeenCalled(); // call stays live
    expect(prisma.callLog.create).not.toHaveBeenCalled();
  });

  it('schedules a retry 4 hours later when not answered', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ status: VoiceCallStatus.DIALING, answeredAt: null }));
    await service.handle('call-1', { type: VoiceEventType.CALL_NOT_ANSWERED });
    expect(queue.add).toHaveBeenCalledWith(
      'dial',
      { companyId: 'co-1', policyId: 'pol-1', campaignType: 'RENEWAL', daysBeforeExpiry: 15 },
      { delay: 4 * 60 * 60 * 1000 },
    );
    expect(prisma.callLog.create.mock.calls[0][0].data.callOutcome).toBe('NO_ANSWER');
  });
});
