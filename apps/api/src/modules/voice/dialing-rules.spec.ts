import { ConsentStatus, PolicyStatus, VoiceCampaignType } from '@prisma/client';
import { DialingInput, evaluateDialingRules, istHour, nextWindowStart } from './dialing-rules';

// 2026-11-05 11:00 IST = 05:30 UTC
const MORNING_IST = new Date('2026-11-05T05:30:00Z');

function input(overrides: Partial<DialingInput> = {}): DialingInput {
  return {
    now: MORNING_IST,
    campaignType: VoiceCampaignType.RENEWAL,
    policy: { status: PolicyStatus.ACTIVE, expiryDate: new Date('2026-12-05'), deletedAt: null },
    hasPhone: true,
    serviceConsent: null,
    promotionalConsent: null,
    isOnDnd: null,
    previousAttemptTimes: [],
    connectedCallsLast7Days: 0,
    capacityAvailable: true,
    ...overrides,
  };
}

describe('evaluateDialingRules', () => {
  it('allows a due renewal call in calling hours', () => {
    expect(evaluateDialingRules(input())).toEqual({ allowed: true });
  });

  it('allows renewal (service) calls without promotional consent or DND lookup', () => {
    expect(evaluateDialingRules(input({ isOnDnd: true })).allowed).toBe(true);
  });

  it.each([PolicyStatus.RENEWED, PolicyStatus.CANCELLED, PolicyStatus.LAPSED, PolicyStatus.DRAFT])(
    'blocks a renewal call when the policy is %s',
    (status) => {
      const d = evaluateDialingRules(input({ policy: { status, expiryDate: new Date(), deletedAt: null } }));
      expect(d).toEqual({ allowed: false, reasons: ['POLICY_NOT_DUE'] });
    },
  );

  it('blocks a deleted policy', () => {
    const d = evaluateDialingRules(
      input({ policy: { status: PolicyStatus.ACTIVE, expiryDate: new Date(), deletedAt: new Date() } }),
    );
    expect(d.allowed).toBe(false);
  });

  it('blocks a customer who opted out, with no retry', () => {
    const d = evaluateDialingRules(input({ serviceConsent: ConsentStatus.REVOKED }));
    expect(d).toEqual({ allowed: false, reasons: ['OPTED_OUT'] });
  });

  it('blocks when there is no phone number', () => {
    expect(evaluateDialingRules(input({ hasPhone: false }))).toEqual({ allowed: false, reasons: ['NO_PHONE'] });
  });

  describe('promotional (new policy) calls', () => {
    const promo = { campaignType: VoiceCampaignType.NEW_POLICY };

    it('need consent and a confirmed non-DND number', () => {
      expect(
        evaluateDialingRules(input({ ...promo, promotionalConsent: ConsentStatus.GRANTED, isOnDnd: false })),
      ).toEqual({ allowed: true });
    });

    it('are blocked without consent', () => {
      const d = evaluateDialingRules(input({ ...promo, isOnDnd: false }));
      expect(d).toEqual({ allowed: false, reasons: ['NO_PROMOTIONAL_CONSENT'] });
    });

    it('are blocked when DND status is unknown', () => {
      const d = evaluateDialingRules(input({ ...promo, promotionalConsent: ConsentStatus.GRANTED, isOnDnd: null }));
      expect(d).toEqual({ allowed: false, reasons: ['DND_OR_UNKNOWN'] });
    });
  });

  it('stops after 3 attempts', () => {
    const t = new Date('2026-11-04T05:00:00Z');
    const d = evaluateDialingRules(input({ previousAttemptTimes: [t, t, t] }));
    expect(d).toEqual({ allowed: false, reasons: ['MAX_ATTEMPTS'] });
  });

  it('allows at most 1 connected bot call per customer per week', () => {
    const d = evaluateDialingRules(input({ connectedCallsLast7Days: 1 }));
    expect(d).toEqual({ allowed: false, reasons: ['WEEKLY_LIMIT'] });
  });

  it('retries at 9 AM IST when outside calling hours', () => {
    const lateNight = new Date('2026-11-05T16:00:00Z'); // 21:30 IST
    const d = evaluateDialingRules(input({ now: lateNight }));
    expect(d).toEqual({
      allowed: false,
      reasons: ['OUTSIDE_CALLING_HOURS'],
      retryAt: new Date('2026-11-06T03:30:00Z'), // 09:00 IST next day
    });
  });

  it('waits 4 hours between attempts', () => {
    const last = new Date('2026-11-05T04:00:00Z'); // 1.5 h before now
    const d = evaluateDialingRules(input({ previousAttemptTimes: [last] }));
    expect(d).toEqual({
      allowed: false,
      reasons: ['MIN_GAP_BETWEEN_ATTEMPTS'],
      retryAt: new Date('2026-11-05T08:00:00Z'),
    });
  });

  it('slows down instead of dialing when there is no capacity', () => {
    const d = evaluateDialingRules(input({ capacityAvailable: false }));
    expect(d.allowed).toBe(false);
    expect(d.allowed === false && d.retryAt).toEqual(new Date(MORNING_IST.getTime() + 10 * 60 * 1000));
  });
});

describe('IST helpers', () => {
  it('computes the IST hour', () => {
    expect(istHour(new Date('2026-11-05T03:30:00Z'))).toBe(9);
    expect(istHour(new Date('2026-11-05T15:29:00Z'))).toBe(20);
  });

  it('finds the window start later the same day when before 9 AM IST', () => {
    expect(nextWindowStart(new Date('2026-11-05T01:00:00Z'))).toEqual(new Date('2026-11-05T03:30:00Z'));
  });
});
