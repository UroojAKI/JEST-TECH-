import { Injectable, Logger } from '@nestjs/common';

export interface PlaceCallRequest {
  voiceCallId: string;
  companyId: string;
  toPhone: string;
}

/**
 * Adapter for the SIP provider / LiveKit bridge (Exotel, Plivo, ...).
 * The real adapter is written once the telecom contract is signed (Phase 0).
 */
export interface VoiceTelephony {
  /** False when lines or GPU capacity are exhausted: the dialer then slows down. */
  hasCapacity(): Promise<boolean>;
  placeCall(req: PlaceCallRequest): Promise<{ providerCallId: string }>;
}

export class TelephonyNotConfiguredError extends Error {
  constructor() {
    super('TELEPHONY_NOT_CONFIGURED');
  }
}

/** Default until a provider is contracted: never dials anyone. */
@Injectable()
export class DisabledVoiceTelephony implements VoiceTelephony {
  private readonly logger = new Logger(DisabledVoiceTelephony.name);

  async hasCapacity(): Promise<boolean> {
    return true;
  }

  async placeCall(req: PlaceCallRequest): Promise<{ providerCallId: string }> {
    this.logger.warn(`Telephony not configured; not dialing voice call ${req.voiceCallId}`);
    throw new TelephonyNotConfiguredError();
  }
}
