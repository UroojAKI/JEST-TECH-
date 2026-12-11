import * as crypto from 'crypto';

/**
 * HMAC request signing between the voice worker and the CRM.
 *
 *   x-voice-timestamp: unix milliseconds
 *   x-voice-signature: hex HMAC-SHA256 of "<timestamp>.<METHOD>.<path>.<raw body>"
 *
 * The path is the full request path including the global prefix and query,
 * e.g. "/api/v1/voice/internal/calls/<id>/context". Requests older than 5 minutes
 * are rejected (replay protection).
 */
export const VOICE_SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000;

export function signVoiceRequest(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  body: string,
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${method.toUpperCase()}.${path}.${body}`)
    .digest('hex');
}

export function verifyVoiceRequest(params: {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  method: string;
  path: string;
  body: string;
  now?: number;
}): boolean {
  const { secret, timestamp, signature, method, path, body } = params;
  if (!timestamp || !signature || !/^\d{10,16}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) {
    return false;
  }
  const now = params.now ?? Date.now();
  if (Math.abs(now - Number(timestamp)) > VOICE_SIGNATURE_MAX_SKEW_MS) return false;

  const expected = Buffer.from(signVoiceRequest(secret, timestamp, method, path, body), 'hex');
  const given = Buffer.from(signature, 'hex');
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}
