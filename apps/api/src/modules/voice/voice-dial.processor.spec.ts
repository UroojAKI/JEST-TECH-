import { ConsentPurpose, ConsentStatus, PolicyStatus, VoiceCallStatus } from '@prisma/client';
import { TelephonyNotConfiguredError } from './telephony/voice-telephony';
import { VoiceDialProcessor } from './voice-dial.processor';

describe('VoiceDialProcessor', () => {
  let prisma: any;
  let queue: { add: jest.Mock };
  let telephony: { hasCapacity: jest.Mock; placeCall: jest.Mock };
  let processor: VoiceDialProcessor;

  const job = { name: 'dial', data: { companyId: 'co-1', policyId: 'pol-1', campaignType: 'RENEWAL', daysBeforeExpiry: 15 } } as any;
  const policy = {
    id: 'pol-1',
    status: PolicyStatus.PENDING_RENEWAL,
    expiryDate: new Date('2026-11-20'),
    deletedAt: null,
    agentId: 'agent-1',
    contact: { id: 'contact-1', phone: '+919800000000', companyId: 'co-1' },
  };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-05T05:30:00Z')); // 11:00 IST
    prisma = {
      policy: { findFirst: jest.fn().mockResolvedValue(policy) },
      contactConsent: { findMany: jest.fn().mockResolvedValue([]) },
      voiceCall: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({ id: 'call-1' }),
        update: jest.fn(),
      },
    };
    queue = { add: jest.fn() };
    telephony = { hasCapacity: jest.fn().mockResolvedValue(true), placeCall: jest.fn().mockResolvedValue({ providerCallId: 'p1' }) };
    processor = new VoiceDialProcessor(prisma, queue as any, telephony);
  });

  afterEach(() => jest.useRealTimers());

  it('dials when every rule passes', async () => {
    await expect(processor.process(job)).resolves.toEqual({ dialing: true, voiceCallId: 'call-1' });
    expect(telephony.placeCall).toHaveBeenCalledWith({ voiceCallId: 'call-1', companyId: 'co-1', toPhone: '+919800000000' });
    expect(prisma.voiceCall.update).toHaveBeenCalledWith({ where: { id: 'call-1' }, data: { status: VoiceCallStatus.DIALING, providerCallId: 'p1' } });
  });

  it('only looks up the policy inside the job company (tenant isolation)', async () => {
    prisma.policy.findFirst.mockResolvedValue(null);
    await expect(processor.process(job)).resolves.toEqual({ skipped: true, reason: 'POLICY_NOT_FOUND' });
    expect(prisma.policy.findFirst.mock.calls[0][0].where).toEqual({ id: 'pol-1', companyId: 'co-1' });
    expect(telephony.placeCall).not.toHaveBeenCalled();
  });

  it('records a skipped call with reasons when the customer opted out', async () => {
    prisma.contactConsent.findMany.mockResolvedValue([{ purpose: ConsentPurpose.SERVICE_CALLS, status: ConsentStatus.REVOKED }]);
    await expect(processor.process(job)).resolves.toEqual({ skipped: true, reasons: ['OPTED_OUT'] });
    expect(prisma.voiceCall.create.mock.calls[0][0].data).toMatchObject({ status: VoiceCallStatus.SKIPPED, skipReasons: ['OPTED_OUT'] });
    expect(telephony.placeCall).not.toHaveBeenCalled();
  });

  it('slows down when there is no capacity, without dropping the job', async () => {
    telephony.hasCapacity.mockResolvedValue(false);
    const res: any = await processor.process(job);
    expect(res.deferred).toBe(true);
    expect(queue.add).toHaveBeenCalledWith('dial', job.data, { delay: 10 * 60 * 1000 });
    expect(prisma.voiceCall.create).not.toHaveBeenCalled();
  });

  it('marks the call FAILED when telephony is not configured', async () => {
    telephony.placeCall.mockRejectedValue(new TelephonyNotConfiguredError());
    const res: any = await processor.process(job);
    expect(res.failed).toBe(true);
    expect(prisma.voiceCall.update).toHaveBeenCalledWith({
      where: { id: 'call-1' },
      data: { status: VoiceCallStatus.FAILED, failureReason: 'TELEPHONY_NOT_CONFIGURED' },
    });
  });
});
