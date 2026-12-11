import { NotFoundException } from '@nestjs/common';
import { VoiceCallStatus } from '@prisma/client';
import { VoiceEventType } from './dto/voice-event.dto';
import { ExotelStatusController } from './exotel-status.controller';
import { ExotelStatusService } from './exotel-status.service';

const CALL_ID = '3f2b8c1e-5d4a-4b7e-9c1f-0a2b3c4d5e6f';

describe('ExotelStatusService', () => {
  let prisma: any;
  let events: { handle: jest.Mock };
  let service: ExotelStatusService;

  beforeEach(() => {
    prisma = { voiceCall: { findFirst: jest.fn().mockResolvedValue({ id: CALL_ID, status: VoiceCallStatus.DIALING }) } };
    events = { handle: jest.fn().mockResolvedValue({ ok: true }) };
    service = new ExotelStatusService(prisma, events as any);
  });

  it.each([
    ['busy', VoiceEventType.CALL_NOT_ANSWERED, 'exotel:busy'],
    ['no-answer', VoiceEventType.CALL_NOT_ANSWERED, 'exotel:no-answer'],
    ['failed', VoiceEventType.CALL_FAILED, 'exotel:failed'],
    ['completed', VoiceEventType.CALL_FAILED, 'exotel:completed_without_bot'],
  ])('a dialling call reported %s becomes %s', async (status, type, reason) => {
    await expect(service.handle({ CallSid: 'CA1', Status: status })).resolves.toEqual({ ok: true, action: type });
    expect(events.handle).toHaveBeenCalledWith(CALL_ID, { type, reason });
    expect(prisma.voiceCall.findFirst.mock.calls[0][0].where).toMatchObject({ providerCallId: 'CA1' });
  });

  it('leaves a call the bot is talking on to the bot', async () => {
    prisma.voiceCall.findFirst.mockResolvedValue({ id: CALL_ID, status: VoiceCallStatus.IN_PROGRESS });
    await expect(service.handle({ CallSid: 'CA1', Status: 'completed' })).resolves.toEqual({ ok: true, action: 'none' });
    expect(events.handle).not.toHaveBeenCalled();
  });

  it('finds the call by CustomField when the CallSid is not stored yet, and only then', async () => {
    prisma.voiceCall.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: CALL_ID, status: VoiceCallStatus.DIALING });
    await service.handle({ CallSid: 'CA1', Status: 'busy', CustomField: CALL_ID });
    expect(prisma.voiceCall.findFirst.mock.calls[1][0].where).toMatchObject({ id: CALL_ID, providerCallId: null });

    prisma.voiceCall.findFirst.mockReset().mockResolvedValue(null);
    events.handle.mockClear();
    await expect(service.handle({ CallSid: 'CA2', Status: 'busy', CustomField: 'not-a-uuid' })).resolves.toEqual({
      ok: true,
      action: 'ignored:unknown_call',
    });
    expect(prisma.voiceCall.findFirst).toHaveBeenCalledTimes(1);
    expect(events.handle).not.toHaveBeenCalled();
  });

  it('ignores incomplete reports', async () => {
    await expect(service.handle({ Status: 'busy' })).resolves.toEqual({ ok: true, action: 'ignored:incomplete' });
    await expect(service.handle({ CallSid: 'CA1', Status: 42 })).resolves.toEqual({ ok: true, action: 'ignored:incomplete' });
    expect(events.handle).not.toHaveBeenCalled();
  });
});

describe('ExotelStatusController', () => {
  const OLD = process.env.EXOTEL_CALLBACK_TOKEN;
  const handle = jest.fn().mockResolvedValue({ ok: true, action: 'none' });
  const controller = new ExotelStatusController({ handle } as any);

  afterEach(() => {
    process.env.EXOTEL_CALLBACK_TOKEN = OLD;
    handle.mockClear();
  });

  it('accepts only the configured token', async () => {
    process.env.EXOTEL_CALLBACK_TOKEN = 'cb_token_0123456789abcdefghij';
    await expect(controller.report('cb_token_0123456789abcdefghij', { CallSid: 'CA1', Status: 'busy' })).resolves.toBeDefined();
    expect(() => controller.report('cb_token_0123456789abcdefghiX', {})).toThrow(NotFoundException);
    expect(() => controller.report('short', {})).toThrow(NotFoundException);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('refuses everything when no token is configured', () => {
    delete process.env.EXOTEL_CALLBACK_TOKEN;
    expect(() => controller.report('', {})).toThrow(NotFoundException);
  });
});
