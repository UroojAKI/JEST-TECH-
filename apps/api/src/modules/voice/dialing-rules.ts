import {
  ConsentStatus,
  PolicyStatus,
  VoiceCampaignType,
} from '@prisma/client';

/**
 * Dialing rules, checked just before every AI call (design section 6).
 * Pure function: all data is passed in, so the rules are fully unit-testable.
 */
export const DIALING_RULES = {
  windowStartHourIst: 9,
  windowEndHourIst: 21,
  maxAttempts: 3,
  minGapHours: 4,
  maxConnectedPerWeek: 1,
  capacityRetryMinutes: 10,
} as const;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export interface DialingInput {
  now: Date;
  campaignType: VoiceCampaignType;
  policy: { status: PolicyStatus; expiryDate: Date; deletedAt: Date | null };
  hasPhone: boolean;
  serviceConsent: ConsentStatus | null;
  promotionalConsent: ConsentStatus | null;
  /** null = DND status unknown (no registry lookup available). */
  isOnDnd: boolean | null;
  /** Earlier attempts for this policy, campaign and reminder offset. */
  previousAttemptTimes: Date[];
  connectedCallsLast7Days: number;
  capacityAvailable: boolean;
}

export type DialDecision =
  | { allowed: true }
  | { allowed: false; reasons: string[]; retryAt?: Date };

const DUE_STATUSES: PolicyStatus[] = [
  PolicyStatus.ACTIVE,
  PolicyStatus.PENDING_RENEWAL,
];

/** Hour of day (0-23) in India Standard Time. */
export function istHour(date: Date): number {
  return new Date(date.getTime() + IST_OFFSET_MS).getUTCHours();
}

/** Next moment the calling window opens (9:00 IST), today or tomorrow. */
export function nextWindowStart(now: Date): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const startIst = Date.UTC(
    ist.getUTCFullYear(),
    ist.getUTCMonth(),
    ist.getUTCDate(),
    DIALING_RULES.windowStartHourIst,
  );
  const todayStart = new Date(startIst - IST_OFFSET_MS);
  return todayStart > now ? todayStart : new Date(todayStart.getTime() + 24 * HOUR_MS);
}

export function evaluateDialingRules(input: DialingInput): DialDecision {
  const reasons: string[] = [];

  // Permanent blocks: never call for this reminder.
  if (!input.hasPhone) reasons.push('NO_PHONE');
  if (input.serviceConsent === ConsentStatus.REVOKED) reasons.push('OPTED_OUT');

  if (input.campaignType === VoiceCampaignType.RENEWAL) {
    const { status, deletedAt } = input.policy;
    if (deletedAt || !DUE_STATUSES.includes(status)) reasons.push('POLICY_NOT_DUE');
  } else {
    // Promotional: consent on file AND confirmed not on DND (unknown counts as DND).
    if (input.promotionalConsent !== ConsentStatus.GRANTED) reasons.push('NO_PROMOTIONAL_CONSENT');
    if (input.isOnDnd !== false) reasons.push('DND_OR_UNKNOWN');
  }

  if (input.previousAttemptTimes.length >= DIALING_RULES.maxAttempts) reasons.push('MAX_ATTEMPTS');
  if (input.connectedCallsLast7Days >= DIALING_RULES.maxConnectedPerWeek) reasons.push('WEEKLY_LIMIT');

  if (reasons.length) return { allowed: false, reasons };

  // Temporary blocks: try again later.
  const hour = istHour(input.now);
  if (hour < DIALING_RULES.windowStartHourIst || hour >= DIALING_RULES.windowEndHourIst) {
    return { allowed: false, reasons: ['OUTSIDE_CALLING_HOURS'], retryAt: nextWindowStart(input.now) };
  }

  const last = input.previousAttemptTimes.reduce<Date | null>(
    (latest, t) => (!latest || t > latest ? t : latest),
    null,
  );
  if (last) {
    const earliest = new Date(last.getTime() + DIALING_RULES.minGapHours * HOUR_MS);
    if (earliest > input.now) {
      return { allowed: false, reasons: ['MIN_GAP_BETWEEN_ATTEMPTS'], retryAt: earliest };
    }
  }

  if (!input.capacityAvailable) {
    return {
      allowed: false,
      reasons: ['NO_CAPACITY'],
      retryAt: new Date(input.now.getTime() + DIALING_RULES.capacityRetryMinutes * 60 * 1000),
    };
  }

  return { allowed: true };
}
