import { UnauthorizedException } from '@nestjs/common';
import { signVoiceRequest, verifyVoiceRequest } from './voice-signature';
import { VoiceServiceAuthGuard } from './voice-service-auth.guard';

const SECRET = 'a'.repeat(40);
const PATH = '/api/v1/voice/internal/calls/c1/events';
const BODY = '{"type":"CALL_ANSWERED"}';

describe('voice request signing', () => {
  const now = 1_793_850_000_000;
  const ts = String(now);
  const sig = signVoiceRequest(SECRET, ts, 'post', PATH, BODY);

  it('accepts a correctly signed request', () => {
    expect(verifyVoiceRequest({ secret: SECRET, timestamp: ts, signature: sig, method: 'POST', path: PATH, body: BODY, now })).toBe(true);
  });

  it.each([
    ['tampered body', { body: '{"type":"CALL_ENDED"}' }],
    ['different path', { path: '/api/v1/voice/internal/calls/OTHER/events' }],
    ['wrong secret', { secret: 'b'.repeat(40) }],
    ['missing signature', { signature: undefined }],
    ['replayed after 6 minutes', { now: now + 6 * 60 * 1000 }],
  ])('rejects a %s', (_name, change) => {
    expect(
      verifyVoiceRequest({ secret: SECRET, timestamp: ts, signature: sig, method: 'POST', path: PATH, body: BODY, now, ...change }),
    ).toBe(false);
  });
});

describe('VoiceServiceAuthGuard', () => {
  const ctx = (headers: Record<string, string>, body = BODY) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ method: 'POST', originalUrl: PATH, headers, rawBody: Buffer.from(body) }),
      }),
    }) as any;

  afterEach(() => delete process.env.VOICE_SERVICE_SECRET);

  it('fails closed when the secret is not configured', () => {
    expect(() => new VoiceServiceAuthGuard().canActivate(ctx({}))).toThrow(UnauthorizedException);
  });

  it('fails closed when the secret is too short', () => {
    process.env.VOICE_SERVICE_SECRET = 'short';
    expect(() => new VoiceServiceAuthGuard().canActivate(ctx({}))).toThrow(UnauthorizedException);
  });

  it('accepts a signed request and rejects an unsigned one', () => {
    process.env.VOICE_SERVICE_SECRET = SECRET;
    const ts = String(Date.now());
    const sig = signVoiceRequest(SECRET, ts, 'POST', PATH, BODY);
    expect(new VoiceServiceAuthGuard().canActivate(ctx({ 'x-voice-timestamp': ts, 'x-voice-signature': sig }))).toBe(true);
    expect(() => new VoiceServiceAuthGuard().canActivate(ctx({}))).toThrow(UnauthorizedException);
  });
});
