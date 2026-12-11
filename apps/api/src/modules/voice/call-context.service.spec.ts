import { NotFoundException } from '@nestjs/common';
import { VoiceCallOutcome, VoiceCallStatus } from '@prisma/client';
import { CallContextService } from './call-context.service';

function makeCall(overrides: any = {}) {
  return {
    id: 'call-1',
    companyId: 'co-1',
    direction: 'OUTBOUND',
    campaignType: 'RENEWAL',
    language: 'hi',
    status: VoiceCallStatus.DIALING,
    verified: false,
    verifyAttempts: 0,
    outcome: null,
    company: { name: 'Jest Insurance Brokers' },
    contact: { firstName: 'Priya', dateOfBirth: new Date('1988-03-14T00:00:00Z') },
    policy: {
      policyNumber: 'POL-MTR-2026-000193',
      expiryDate: new Date('2026-11-17T18:30:00Z'), // 18 Nov IST
      vehicleId: 'veh-1',
      companyId: 'co-1',
      vehicle: { registrationNumber: 'KA 05 MX 7712' },
      quotation: { insurerName: 'Acme General', productType: 'Private Car Package', healthPlanCategory: null },
    },
    scriptVersion: { version: 3, content: { approvedBenefits: ['A', 'B', 'C', 'D'] } },
    ...overrides,
  };
}

describe('CallContextService', () => {
  let prisma: any;
  let service: CallContextService;

  beforeEach(() => {
    prisma = { voiceCall: { findUnique: jest.fn(), update: jest.fn() } };
    service = new CallContextService(prisma);
  });

  it('before verification, shares only the first name and how to verify', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(makeCall());
    const ctx: any = await service.buildContext('call-1');
    expect(ctx.customer_first_name).toBe('Priya');
    expect(ctx.verification).toEqual({ method: 'VEHICLE_LAST4', verified: false, attempts_left: 2 });
    expect(ctx.policy).toBeUndefined();
  });

  it('after verification, shares minimal policy facts and never PII', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(makeCall({ verified: true }));
    const ctx: any = await service.buildContext('call-1');
    expect(ctx.policy).toEqual({
      insurer: 'Acme General',
      line_of_business: 'MOTOR',
      product: 'Private Car Package',
      policy_number_last4: '0193',
      vehicle_reg_last4: '7712',
      expiry_date: '2026-11-18',
      renewal_premium_inr: null,
    });
    expect(ctx.approved_benefits).toEqual(['A', 'B', 'C']);

    const json = JSON.stringify(ctx);
    expect(json).not.toContain('1988'); // date of birth
    expect(json).not.toContain('POL-MTR-2026-000193'); // full policy number
    expect(json).not.toContain('KA05MX'); // full registration
  });

  it('refuses a call whose policy belongs to another company', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(makeCall({ companyId: 'co-OTHER' }));
    await expect(service.buildContext('call-1')).rejects.toThrow(NotFoundException);
  });

  it('verifies the vehicle number in the CRM and moves the call in progress', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(makeCall());
    await expect(service.verify('call-1', { vehicleLast4: '7712' })).resolves.toEqual({ verified: true, attemptsLeft: 1 });
    expect(prisma.voiceCall.update).toHaveBeenCalledWith({
      where: { id: 'call-1' },
      data: { verifyAttempts: 1, verified: true, status: VoiceCallStatus.IN_PROGRESS },
    });
  });

  it('verifies year of birth for health policies', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(
      makeCall({ policy: { ...makeCall().policy, vehicleId: null, vehicle: null } }),
    );
    await expect(service.verify('call-1', { yearOfBirth: '1988' })).resolves.toEqual({ verified: true, attemptsLeft: 1 });
  });

  it('records VERIFICATION_FAILED after 2 wrong answers and stops checking', async () => {
    prisma.voiceCall.findUnique.mockResolvedValue(makeCall({ verifyAttempts: 1 }));
    await expect(service.verify('call-1', { vehicleLast4: '0000' })).resolves.toEqual({ verified: false, attemptsLeft: 0 });
    expect(prisma.voiceCall.update.mock.calls[0][0].data).toEqual({
      verifyAttempts: 2,
      verified: false,
      outcome: VoiceCallOutcome.VERIFICATION_FAILED,
    });

    prisma.voiceCall.findUnique.mockResolvedValue(makeCall({ verifyAttempts: 2 }));
    await expect(service.verify('call-1', { vehicleLast4: '7712' })).resolves.toEqual({ verified: false, attemptsLeft: 0 });
    expect(prisma.voiceCall.update).toHaveBeenCalledTimes(1);
  });
});

describe('CallContextService.findLiveOutbound', () => {
  let prisma: any;
  let service: CallContextService;

  beforeEach(() => {
    prisma = { voiceCall: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) } };
    service = new CallContextService(prisma);
  });

  it("finds the live renewal call by Exotel's CallSid", async () => {
    prisma.voiceCall.findFirst.mockResolvedValue({ id: 'call-1', language: 'hi' });
    await expect(service.findLiveOutbound('CA1', [])).resolves.toEqual({ id: 'call-1', language: 'hi' });
    expect(prisma.voiceCall.findFirst.mock.calls[0][0].where).toMatchObject({
      providerCallId: 'CA1',
      direction: 'OUTBOUND',
      status: { in: [VoiceCallStatus.DIALING, VoiceCallStatus.IN_PROGRESS] },
    });
    expect(prisma.voiceCall.findMany).not.toHaveBeenCalled();
  });

  it("falls back to the one recent call to the stream's number", async () => {
    prisma.voiceCall.findMany.mockResolvedValue([
      { id: 'call-1', language: 'ta', contact: { phone: '+91 98765 00001' } },
      { id: 'call-2', language: 'en', contact: { phone: '+919876500002' } },
    ]);
    await expect(service.findLiveOutbound('CA1', ['09876500001', '08047000000'])).resolves.toEqual({
      id: 'call-1',
      language: 'ta',
    });
  });

  it('two recent calls to the same number, or none, is not found', async () => {
    prisma.voiceCall.findMany.mockResolvedValue([
      { id: 'call-1', language: 'ta', contact: { phone: '9876500001' } },
      { id: 'call-2', language: 'en', contact: { phone: '+919876500001' } },
    ]);
    await expect(service.findLiveOutbound('CA1', ['9876500001'])).rejects.toThrow(NotFoundException);
    await expect(service.findLiveOutbound('CA1', [])).rejects.toThrow(NotFoundException);
  });
});
