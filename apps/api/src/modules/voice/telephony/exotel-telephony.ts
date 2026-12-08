import { Injectable, Logger } from '@nestjs/common';
import { VoiceCallDirection, VoiceCallStatus } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { PlaceCallRequest, TelephonyNotConfiguredError, VoiceTelephony } from './voice-telephony';

/**
 * Renewal calls through Exotel: "connect a number to a call flow".
 * Exotel rings the customer; when they answer, it runs the renewal flow, whose Voicebot applet
 * streams the call to the voice agent (services/voice-agent, agent/exotel.py). The agent finds
 * this call in the CRM by Exotel's CallSid, stored as providerCallId.
 *
 * Docs: https://developer.exotel.com/docs/voice-v1/api-reference/connect-to-flow
 */
export interface ExotelConfig {
  accountSid: string;
  apiKey: string;
  apiToken: string;
  /** api.in.exotel.com (Mumbai cluster) or api.exotel.com (Singapore cluster). */
  host: string;
  /** The ExoPhone the customer sees. */
  callerId: string;
  /** App id of the renewal call flow (App Bazaar > My Apps). */
  renewalAppId: string;
  /** Public URL of POST /api/v1/voice/exotel/status/<token>; empty: no status reports. */
  statusCallbackUrl?: string;
  /** Most calls ringing or talking at once (lines and bot capacity). */
  maxConcurrentCalls: number;
  /** Seconds a call may last at most. */
  timeLimitSeconds: number;
}

const CONNECT_TIMEOUT_MS = 10_000;
/** A call counted as busy for capacity only this long: stuck rows must not block the dialer. */
const LIVE_WINDOW_MS = 30 * 60 * 1000;

export function exotelConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ExotelConfig | null {
  const required = {
    accountSid: env.EXOTEL_ACCOUNT_SID,
    apiKey: env.EXOTEL_API_KEY,
    apiToken: env.EXOTEL_API_TOKEN,
    callerId: env.EXOTEL_CALLER_ID,
    renewalAppId: env.EXOTEL_RENEWAL_APP_ID,
  };
  if (Object.values(required).some((v) => !v?.trim())) return null;
  const callbackBase = env.EXOTEL_STATUS_CALLBACK_BASE_URL?.trim().replace(/\/+$/, '');
  const token = exotelCallbackToken(env);
  return {
    accountSid: required.accountSid!.trim(),
    apiKey: required.apiKey!.trim(),
    apiToken: required.apiToken!.trim(),
    callerId: required.callerId!.trim(),
    renewalAppId: required.renewalAppId!.trim(),
    host: env.EXOTEL_API_HOST?.trim() || 'api.in.exotel.com',
    statusCallbackUrl: callbackBase && token ? `${callbackBase}/api/v1/voice/exotel/status/${token}` : undefined,
    maxConcurrentCalls: positiveInt(env.EXOTEL_MAX_CONCURRENT_CALLS, 5),
    timeLimitSeconds: positiveInt(env.EXOTEL_CALL_TIME_LIMIT_SECONDS, 600),
  };
}

/** Secret in the status callback URL (Exotel does not sign its callbacks). Min 24 characters. */
export function exotelCallbackToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const token = env.EXOTEL_CALLBACK_TOKEN?.trim();
  return token && /^[A-Za-z0-9_-]{24,}$/.test(token) ? token : undefined;
}

/** Indian mobile/landline numbers in E.164 (+91...). Other formats are passed through unchanged. */
export function toE164India(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length === 10) return `+91${d}`;
  if (d.length === 11 && d.startsWith('0')) return `+91${d.slice(1)}`;
  if (d.length === 12 && d.startsWith('91')) return `+${d}`;
  return phone.trim().startsWith('+') ? `+${d}` : phone.trim();
}

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export class ExotelApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(`EXOTEL_${status}: ${message}`.slice(0, 200));
  }
}

@Injectable()
export class ExotelVoiceTelephony implements VoiceTelephony {
  private readonly logger = new Logger(ExotelVoiceTelephony.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ExotelConfig,
    private readonly http: typeof fetch = fetch,
  ) {}

  async hasCapacity(): Promise<boolean> {
    const live = await this.prisma.voiceCall.count({
      where: {
        direction: VoiceCallDirection.OUTBOUND,
        status: { in: [VoiceCallStatus.DIALING, VoiceCallStatus.IN_PROGRESS] },
        updatedAt: { gte: new Date(Date.now() - LIVE_WINDOW_MS) },
      },
    });
    return live < this.config.maxConcurrentCalls;
  }

  async placeCall(req: PlaceCallRequest): Promise<{ providerCallId: string }> {
    const c = this.config;
    const form = new URLSearchParams({
      From: toE164India(req.toPhone),
      CallerId: c.callerId,
      Url: `http://my.exotel.com/${c.accountSid}/exoml/start_voice/${c.renewalAppId}`,
      CallType: 'trans',
      TimeLimit: String(c.timeLimitSeconds),
      TimeOut: '30',
      CustomField: req.voiceCallId,
    });
    if (c.statusCallbackUrl) {
      form.set('StatusCallback', c.statusCallbackUrl);
      form.set('StatusCallbackContentType', 'application/json');
      form.append('StatusCallbackEvents[0]', 'terminal');
    }

    const url = `https://${c.host}/v1/Accounts/${encodeURIComponent(c.accountSid)}/Calls/connect.json`;
    let res: Response;
    try {
      res = await this.http(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${c.apiKey}:${c.apiToken}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
      });
    } catch (err: any) {
      throw new ExotelApiError(0, err?.name === 'TimeoutError' ? 'timeout' : String(err?.message ?? err));
    }

    const body: any = await res.json().catch(() => null);
    if (!res.ok) {
      const message = body?.RestException?.Message ?? res.statusText ?? 'request failed';
      // Never log the request: it carries the customer's number.
      this.logger.warn(`Exotel refused voice call ${req.voiceCallId}: ${res.status} ${message}`);
      throw new ExotelApiError(res.status, message);
    }
    const sid = body?.Call?.Sid;
    if (typeof sid !== 'string' || !sid) throw new ExotelApiError(res.status, 'no Call.Sid in response');
    this.logger.log(`Voice call ${req.voiceCallId} dialing via Exotel (${sid})`);
    return { providerCallId: sid };
  }
}

/** Exotel when fully configured and VOICE_TELEPHONY_PROVIDER=exotel; otherwise null. */
export function exotelTelephonyFromEnv(prisma: PrismaService, env = process.env): ExotelVoiceTelephony | null {
  if (env.VOICE_TELEPHONY_PROVIDER !== 'exotel') return null;
  const config = exotelConfigFromEnv(env);
  if (!config) throw new TelephonyNotConfiguredError();
  return new ExotelVoiceTelephony(prisma, config);
}
