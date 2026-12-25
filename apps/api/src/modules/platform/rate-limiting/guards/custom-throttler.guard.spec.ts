import { CustomThrottlerGuard } from './custom-throttler.guard';

describe('CustomThrottlerGuard (P-04: Spoofed forwarding header protection)', () => {
  function makeGuard() {
    return new CustomThrottlerGuard(
      [] as any,
      {} as any,
      {} as any,
    );
  }

  it('ignores client-supplied X-Forwarded-For headers and uses Express-resolved req.ip', async () => {
    const guard = makeGuard() as any;

    const req1 = {
      ip: '203.0.113.10',
      headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' },
    };
    const req2 = {
      ip: '203.0.113.10',
      headers: { 'x-forwarded-for': '9.9.9.9' },
    };

    expect(await guard.getTracker(req1)).toBe('ip_203.0.113.10');
    expect(await guard.getTracker(req2)).toBe('ip_203.0.113.10');
  });

  it('still prioritizes authenticated req.user.id over IP', async () => {
    const guard = makeGuard() as any;
    const req = {
      user: { id: 'user-42' },
      ip: '203.0.113.10',
      headers: { 'x-forwarded-for': '8.8.8.8' },
    };

    expect(await guard.getTracker(req)).toBe('user_user-42');
  });

  it('falls back to req.socket.remoteAddress when req.ip is absent', async () => {
    const guard = makeGuard() as any;
    const req = {
      headers: { 'x-forwarded-for': '5.5.5.5' },
      socket: { remoteAddress: '198.51.100.7' },
    };

    expect(await guard.getTracker(req)).toBe('ip_198.51.100.7');
  });
});
