export const VOICE_DIAL_QUEUE = 'voice-dial';
export const VOICE_DIAL_JOB = 'dial';

/** Days before expiry at which the renewal reminder also places an AI call. */
export const VOICE_RENEWAL_OFFSETS = [30, 15, 7];

/** DI token for the telephony adapter (SIP provider). */
export const VOICE_TELEPHONY = Symbol('VOICE_TELEPHONY');

export interface VoiceDialJobData {
  companyId: string;
  policyId: string;
  campaignType: 'RENEWAL' | 'NEW_POLICY';
  daysBeforeExpiry?: number;
}

/** Feature flag: no AI call is ever queued unless this is exactly "true". */
export function voiceCallsEnabled(): boolean {
  return process.env.VOICE_CALLS_ENABLED === 'true';
}

/** Shared secret for HMAC-signed requests between the voice worker and the CRM. */
export function voiceServiceSecret(): string | undefined {
  const secret = process.env.VOICE_SERVICE_SECRET;
  return secret && secret.length >= 32 ? secret : undefined;
}
