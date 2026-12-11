import 'reflect-metadata';
import { ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, TaskPriority, TaskType, VoiceCallOutcome, VoiceCallStatus } from '@prisma/client';
import { InboundCallService } from './inbound-call.service';

const NOW = new Date('2026-12-07T03:30:00Z'); // Monday 9:00 AM IST

describe('InboundCallService', () => {
  let prisma: any;
  let numbering: { generateNext: jest.Mock };
  let service: InboundCallService;
  const env = process.env.VOICE_HELPLINE_COMPANY_ID;

  const call = (overrides: any = {}) => ({
    id: 'call-1',
    companyId: 'co-1',
    direction: 'INBOUND',
    status: VoiceCallStatus.IN_PROGRESS,
    outcome: null,
    verified: true,
    verifyAttempts: 1,
    contactId: 'contact-1',
    callerPhone: '+91 98765 00002',
    company: { name: 'Jest Insurance Brokers' },
    contact: { id: 'contact-1', companyId: 'co-1', firstName: 'Ravi', dateOfBirth: new Date('1985-06-01T00:00:00Z'), customer: { id: 'cust-1' } },
    agent: { userId: 'user-meena', user: { firstName: 'Meena' } },
    ...overrides,
  });

  beforeEach(() => {
    process.env.VOICE_HELPLINE_COMPANY_ID = 'co-1';
    prisma = {
      company: { findUnique: jest.fn().mockResolvedValue({ name: 'Jest Insurance Brokers' }) },
      contact: { findUnique: jest.fn() },
      policy: { findMany: jest.fn().mockResolvedValue([]) },
      claim: { findMany: jest.fn().mockResolvedValue([]) },
      task: { findMany: jest.fn().mockResolvedValue([]), create: jest.fn().mockResolvedValue({ taskCode: 'TSK-000482' }) },
      voiceCall: {
        create: jest.fn().mockResolvedValue({ id: 'call-1' }),
        findUnique: jest.fn().mockResolvedValue(call()),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      voiceCallTurn: { createMany: jest.fn() },
      callLog: { create: jest.fn() },
      contactConsent: { upsert: jest.fn() },
      user: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    prisma.$transaction = jest.fn((fn: any) => fn(prisma));
    numbering = { generateNext: jest.fn().mockResolvedValue('TSK-000482') };
    service = new InboundCallService(prisma, numbering as any);
  });
  afterEach(() => {
    delete process.env.VOICE_HELPLINE_FALLBACK_USER_ID;
  });
  afterAll(() => {
    process.env.VOICE_HELPLINE_COMPANY_ID = env;
  });

  // ------------------------------------------------------------ start

  it('refuses calls when the helpline is not configured', async () => {
    delete process.env.VOICE_HELPLINE_COMPANY_ID;
    await expect(service.startCall({ callerPhone: '+919876500002', language: 'en' })).rejects.toThrow(ServiceUnavailableException);
  });

  it('a known caller: says how to verify, and nothing personal', async () => {
    prisma.$queryRaw.mockResolvedValue([{ id: 'contact-1' }]);
    prisma.contact.findUnique.mockResolvedValue({ id: 'contact-1', dateOfBirth: new Date('1985-06-01'), assignedAgentId: 'agent-1' });
    const ctx: any = await service.startCall({ callerPhone: '+91 98765-00002', language: 'hi' }, NOW);

    expect(ctx).toMatchObject({ call_id: 'call-1', broker: 'Jest Insurance Brokers', found: true,
      verification: { method: 'YEAR_OF_BIRTH', attempts_left: 2 }, today: 'Monday 7 December 2026 (2026-12-07)' });
    expect(JSON.stringify(ctx)).not.toMatch(/Ravi|1985/);
    expect(prisma.$queryRaw.mock.calls[0].slice(1)).toEqual(['co-1', '9876500002']); // matched on the last 10 digits
    expect(prisma.voiceCall.create.mock.calls[0][0].data).toMatchObject({
      direction: 'INBOUND', contactId: 'contact-1', agentId: 'agent-1', status: 'IN_PROGRESS', language: 'hi',
    });
  });

  it('an unknown number, or a number shared by two contacts, gets general help only', async () => {
    for (const rows of [[], [{ id: 'a' }, { id: 'b' }]]) {
      prisma.$queryRaw.mockResolvedValue(rows);
      const ctx: any = await service.startCall({ callerPhone: '+919000000000', language: 'en' }, NOW);
      expect(ctx.found).toBe(false);
      expect(ctx.verification).toBeUndefined();
    }
    expect(prisma.contact.findUnique).not.toHaveBeenCalled();
    expect(prisma.voiceCall.create.mock.calls[1][0].data.contactId).toBeNull();
  });

  it('a contact with no birth date uses the last 4 of a vehicle; with neither, counts as unknown', async () => {
    prisma.$queryRaw.mockResolvedValue([{ id: 'contact-1' }]);
    prisma.contact.findUnique.mockResolvedValue({ id: 'contact-1', dateOfBirth: null, assignedAgentId: null });
    prisma.policy.findMany.mockResolvedValue([{ vehicle: { registrationNumber: 'KA 01 AB 7712' } }]);
    expect(((await service.startCall({ callerPhone: '9876500001', language: 'en' }, NOW)) as any).verification.method)
      .toBe('VEHICLE_LAST4');
    prisma.policy.findMany.mockResolvedValue([]);
    expect((await service.startCall({ callerPhone: '9876500001', language: 'en' }, NOW)).found).toBe(false);
  });

  // ------------------------------------------------------------ verify

  it('verifies the year of birth in the CRM and counts attempts', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ verified: false, verifyAttempts: 0 }));
    expect(await service.verify('call-1', { yearOfBirth: '1984' })).toEqual({ verified: false, attemptsLeft: 1 });
    prisma.voiceCall.findUnique.mockResolvedValue(call({ verified: false, verifyAttempts: 1 }));
    expect(await service.verify('call-1', { yearOfBirth: '1983' })).toEqual({ verified: false, attemptsLeft: 0 });
    expect(prisma.voiceCall.update.mock.calls[1][0].data.outcome).toBe(VoiceCallOutcome.VERIFICATION_FAILED);
  });

  it('verifies against any of the caller vehicles', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ verified: false, verifyAttempts: 0,
      contact: { ...call().contact, dateOfBirth: null } }));
    prisma.policy.findMany.mockResolvedValue([{ vehicle: { registrationNumber: 'KA05HJ3391' } }, { vehicle: { registrationNumber: 'KA 01 AB 7712' } }]);
    expect(await service.verify('call-1', { vehicleLast4: '7712' })).toEqual({ verified: true, attemptsLeft: 1 });
  });

  it('never treats an outbound call as a helpline call', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ direction: 'OUTBOUND' }));
    await expect(service.verify('call-1', { yearOfBirth: '1985' })).rejects.toThrow(NotFoundException);
  });

  // ------------------------------------------------------------ context

  it('after verification, gives policies and claims in plain words, without health claim details', async () => {
    prisma.policy.findMany.mockResolvedValue([{
      policyNumber: 'POL-HLT-2026-000077', actualPolicyNumber: 'SH/2026/5530', status: 'ACTIVE',
      expiryDate: new Date('2026-12-29T18:30:00Z'), premiumAmount: new Prisma.Decimal(18200), actualPremium: null,
      paymentStatus: 'SUCCESS', insurerNameSnapshot: 'Star Health', vehicleId: null, vehicle: null,
      quotation: { insurerName: 'Star', productType: 'Family Health Optima', healthPlanCategory: 'FAMILY_FLOATER' },
    }]);
    prisma.claim.findMany.mockResolvedValue([{
      claimNumber: 'CLM-2026-7310', status: 'SETTLED', reportedDate: new Date('2026-11-02T05:00:00Z'),
      claimAmount: new Prisma.Decimal(60000), approvedAmount: new Prisma.Decimal(56000),
      description: 'Admitted for a medical condition', policy: { policyNumber: 'X', actualPolicyNumber: 'SH/2026/5530', vehicleId: null },
    }]);
    const ctx: any = await service.getContext('call-1', NOW);
    expect(ctx.customer).toEqual({ name: 'Ravi', advisor: 'Meena' });
    expect(ctx.policies[0]).toEqual({
      policy_ending: '5530', product: 'Family Health Optima', insurer: 'Star Health', line_of_business: 'HEALTH',
      status: 'Active', expiry_date: '2026-12-30', premium_inr: '18,200', payment_status: 'Paid',
    });
    expect(ctx.claims[0]).toMatchObject({ claim_ending: '7310', status: 'Settled, the amount has been paid',
      about: null, claimed_inr: '60,000', approved_inr: '56,000' });
    expect(JSON.stringify(ctx)).not.toContain('medical');
  });

  it('refuses account data and account actions before verification', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ verified: false }));
    await expect(service.getContext('call-1')).rejects.toThrow(ForbiddenException);
    await expect(service.registerComplaint('call-1', { summary: 'x', category: 'CLAIM' })).rejects.toThrow(ForbiddenException);
    await expect(service.recordOptOut('call-1')).rejects.toThrow(ForbiddenException);
    await expect(service.bookAppointment('call-1', { when: '2026-12-08T11:00', mode: 'PHONE' })).rejects.toThrow(ForbiddenException);
  });

  // ------------------------------------------------------------ actions

  it('books a free slot as a task for the advisor', async () => {
    const res = await service.bookAppointment('call-1', { when: '2026-12-08T11:30', mode: 'OFFICE_VISIT', purpose: 'renew bike policy' }, NOW);
    expect(res).toEqual({ ok: true, when: '2026-12-08T11:30', mode: 'OFFICE_VISIT', reference: '000482' });
    expect(prisma.task.create.mock.calls[0][0].data).toMatchObject({
      type: TaskType.MEETING, assignedToId: 'user-meena', customerId: 'cust-1',
      dueDate: new Date('2026-12-08T06:00:00Z'),
    });
    expect(prisma.task.create.mock.calls[0][0].data.description).toContain('renew bike policy');
  });

  it('a taken or closed slot is not booked; free times are offered', async () => {
    prisma.task.findMany.mockResolvedValue([{ dueDate: new Date('2026-12-08T05:30:00Z') }]); // 11:00 IST
    const res: any = await service.bookAppointment('call-1', { when: '2026-12-08T11:00', mode: 'PHONE' }, NOW);
    expect(res).toEqual({ ok: false, reason: 'That time is already taken.',
      suggestions: ['2026-12-08T11:30', '2026-12-08T12:00', '2026-12-08T12:30'] });
    expect(prisma.task.findMany.mock.calls[0][0].where.assignedToId).toBe('user-meena');
    expect(((await service.bookAppointment('call-1', { when: '2026-12-13T11:00', mode: 'PHONE' }, NOW)) as any).reason)
      .toContain('Sundays');
    expect(prisma.task.create).not.toHaveBeenCalled();
  });

  it('a complaint becomes a high-priority task; its number is the reference', async () => {
    const res = await service.registerComplaint('call-1', { summary: 'Claim paid 56,000 of 60,000 with no reason', category: 'CLAIM' }, NOW);
    expect(res).toEqual({ ok: true, reference: '000482', response_hours: 24 });
    const data = prisma.task.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ taskCode: 'TSK-000482', type: TaskType.FOLLOW_UP, priority: TaskPriority.HIGH,
      dueDate: new Date('2026-12-08T03:30:00Z') });
    expect(data.description).toContain('56,000 of 60,000');
  });

  it('an unknown caller can ask for a call back: unassigned, with the number to call', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ verified: false, contact: null, contactId: null, agent: null,
      callerPhone: '+919000000000' }));
    await service.scheduleCallback('call-1', { when: 'tomorrow morning' });
    const data = prisma.task.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ type: TaskType.CALL, assignedToId: null, customerId: null });
    expect(data.description).toContain('"tomorrow morning"');
    expect(data.description).toContain('+919000000000');
  });

  it('with a fallback staff member set, an unknown caller\'s call back goes to them (same company only)', async () => {
    process.env.VOICE_HELPLINE_FALLBACK_USER_ID = 'user-desk';
    prisma.user.findFirst.mockResolvedValue({ id: 'user-desk' });
    prisma.voiceCall.findUnique.mockResolvedValue(call({ verified: false, contact: null, contactId: null, agent: null }));
    await service.scheduleCallback('call-1', {});
    expect(prisma.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user-desk', companyId: 'co-1', deletedAt: null },
    }));
    expect(prisma.task.create.mock.calls[0][0].data.assignedToId).toBe('user-desk');

    // A user of another company (or a deleted one) is not found: the task stays unassigned.
    prisma.user.findFirst.mockResolvedValue(null);
    await service.scheduleCallback('call-1', {});
    expect(prisma.task.create.mock.calls[1][0].data.assignedToId).toBeNull();
  });

  it('a verified caller\'s tasks go to their advisor even when a fallback is set', async () => {
    process.env.VOICE_HELPLINE_FALLBACK_USER_ID = 'user-desk';
    await service.scheduleCallback('call-1', {});
    expect(prisma.task.create.mock.calls[0][0].data.assignedToId).toBe('user-meena');
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('opt-out revokes both kinds of calls', async () => {
    await service.recordOptOut('call-1', NOW);
    expect(prisma.contactConsent.upsert).toHaveBeenCalledTimes(2);
    expect(prisma.contactConsent.upsert.mock.calls[0][0].create).toMatchObject({ contactId: 'contact-1', status: 'REVOKED' });
  });

  it('no action after the call has ended', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ status: VoiceCallStatus.COMPLETED }));
    await expect(service.scheduleCallback('call-1', {})).rejects.toThrow('ended');
  });

  // ------------------------------------------------------------ end of call

  it('the end of the call saves outcome, transcript and an INBOUND call log', async () => {
    const res = await service.handleEvent('call-1', {
      type: 'CALL_ENDED', outcome: VoiceCallOutcome.COMPLAINT_REGISTERED, durationSeconds: 95, modelVersion: 'gemma3:12b',
      actions: [{ type: 'COMPLAINT_REGISTERED', reference: '000482' }],
      turns: [{ seq: 0, speaker: 'BOT', text: 'Thank you for calling' }],
    }, NOW);
    expect(res).toEqual({ ok: true, outcome: 'COMPLAINT_REGISTERED' });
    expect(prisma.voiceCall.updateMany.mock.calls[0][0].data).toMatchObject({ status: 'COMPLETED', outcome: 'COMPLAINT_REGISTERED' });
    expect(prisma.voiceCallTurn.createMany).toHaveBeenCalled();
    expect(prisma.callLog.create.mock.calls[0][0].data).toMatchObject({
      contactId: 'contact-1', callType: 'INBOUND', source: 'AI', notes: 'AI helpline call: COMPLAINT_REGISTERED (done: COMPLAINT_REGISTERED)',
    });
    expect(prisma.task.create).not.toHaveBeenCalled(); // the complaint task was made during the call
  });

  it('a caller promised a person gets an urgent call-back task (no live transfer yet)', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ verified: false, outcome: VoiceCallOutcome.VERIFICATION_FAILED }));
    await service.handleEvent('call-1', { type: 'CALL_ENDED', outcome: VoiceCallOutcome.TRANSFERRED, reason: 'identity_mismatch' }, NOW);
    expect(prisma.voiceCall.updateMany.mock.calls[0][0].data.outcome).toBe('VERIFICATION_FAILED'); // the CRM's record wins
    expect(prisma.callLog.create.mock.calls[0][0].data.contactId).toBeNull(); // not verified: not on their timeline
    expect(prisma.task.create.mock.calls[0][0].data).toMatchObject({ priority: TaskPriority.URGENT, assignedToId: null });
  });

  it('ignores a repeated end event', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(call({ status: VoiceCallStatus.COMPLETED }));
    expect(await service.handleEvent('call-1', { type: 'CALL_ENDED' })).toEqual({ ignored: true, status: 'COMPLETED' });
  });
});
