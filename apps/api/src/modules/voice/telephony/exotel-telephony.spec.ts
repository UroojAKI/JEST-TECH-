import { VoiceCallDirection, VoiceCallStatus } from '@prisma/client';
import {
  ExotelApiError,
  ExotelConfig,
  ExotelVoiceTelephony,
  exotelCallbackToken,
  exotelConfigFromEnv,
  exotelTelephonyFromEnv,
  toE164India,
} from './exotel-telephony';
import { TelephonyNotConfiguredError } from './voice-telephony';

const env = {
  VOICE_TELEPHONY_PROVIDER: 'exotel',
  EXOTEL_ACCOUNT_SID: 'jest1',
  EXOTEL_API_KEY: 'key',
  EXOTEL_API_TOKEN: 'token',
  EXOTEL_CALLER_ID: '08047000000',
  EXOTEL_RENEWAL_APP_ID: '123456',
  EXOTEL_STATUS_CALLBACK_BASE_URL: 'https://crm.example.com/',
  EXOTEL_CALLBACK_TOKEN: 'cb_token_0123456789abcdefghij',
};

function response(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, statusText: 'x', json: async () => body } as any;
}

describe('ExotelVoiceTelephony', () => {
  let prisma: any;
  let http: jest.Mock;
  let telephony: ExotelVoiceTelephony;
  let config: ExotelConfig;

  beforeEach(() => {
    prisma = { voiceCall: { count: jest.fn().mockResolvedValue(0) } };
    http = jest.fn().mockResolvedValue(response(200, { Call: { Sid: 'CA-abc123', Status: 'in-progress' } }));
    config = exotelConfigFromEnv(env as any)!;
    telephony = new ExotelVoiceTelephony(prisma, config, http as any);
  });

  it('dials the customer into the renewal flow and returns the CallSid', async () => {
    await expect(
      telephony.placeCall({ voiceCallId: 'call-1', companyId: 'co-1', toPhone: '98765 00001' }),
    ).resolves.toEqual({ providerCallId: 'CA-abc123' });

    const [url, init] = http.mock.calls[0];
    expect(url).toBe('https://api.in.exotel.com/v1/Accounts/jest1/Calls/connect.json');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Basic ${Buffer.from('key:token').toString('base64')}`);
    const form = new URLSearchParams(init.body);
    expect(form.get('From')).toBe('+919876500001');
    expect(form.get('CallerId')).toBe('08047000000');
    expect(form.get('Url')).toBe('http://my.exotel.com/jest1/exoml/start_voice/123456');
    expect(form.get('CustomField')).toBe('call-1');
    expect(form.get('StatusCallback')).toBe(
      'https://crm.example.com/api/v1/voice/exotel/status/cb_token_0123456789abcdefghij',
    );
    expect(form.get('StatusCallbackContentType')).toBe('application/json');
    expect(form.get('StatusCallbackEvents[0]')).toBe('terminal');
  });

  it("reports Exotel's refusal without the customer's number", async () => {
    http.mockResolvedValue(response(400, { RestException: { Status: 400, Message: 'Invalid From number' } }));
    const err = await telephony
      .placeCall({ voiceCallId: 'call-1', companyId: 'co-1', toPhone: '+919876500001' })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ExotelApiError);
    expect(err.message).toBe('EXOTEL_400: Invalid From number');
    expect(err.message).not.toContain('9876500001');
  });

  it('fails on a network error or a reply without a CallSid', async () => {
    http.mockRejectedValueOnce(Object.assign(new Error('aborted'), { name: 'TimeoutError' }));
    await expect(telephony.placeCall({ voiceCallId: 'c', companyId: 'co', toPhone: '9876500001' })).rejects.toThrow(
      'EXOTEL_0: timeout',
    );
    http.mockResolvedValueOnce(response(200, { Call: {} }));
    await expect(telephony.placeCall({ voiceCallId: 'c', companyId: 'co', toPhone: '9876500001' })).rejects.toThrow(
      'no Call.Sid',
    );
  });

  it('has capacity only below the concurrent call limit, counting recent live outbound calls', async () => {
    prisma.voiceCall.count.mockResolvedValue(config.maxConcurrentCalls - 1);
    await expect(telephony.hasCapacity()).resolves.toBe(true);
    prisma.voiceCall.count.mockResolvedValue(config.maxConcurrentCalls);
    await expect(telephony.hasCapacity()).resolves.toBe(false);
    const where = prisma.voiceCall.count.mock.calls[0][0].where;
    expect(where.direction).toBe(VoiceCallDirection.OUTBOUND);
    expect(where.status.in).toEqual([VoiceCallStatus.DIALING, VoiceCallStatus.IN_PROGRESS]);
    expect(where.updatedAt.gte).toBeInstanceOf(Date);
  });
});

describe('Exotel configuration', () => {
  it('is off unless the provider is exotel, and refuses to start half configured', () => {
    expect(exotelTelephonyFromEnv({} as any, {} as any)).toBeNull();
    expect(() =>
      exotelTelephonyFromEnv({} as any, { VOICE_TELEPHONY_PROVIDER: 'exotel', EXOTEL_API_KEY: 'k' } as any),
    ).toThrow(TelephonyNotConfiguredError);
    expect(exotelTelephonyFromEnv({} as any, env as any)).toBeInstanceOf(ExotelVoiceTelephony);
  });

  it('sends no status callback without a strong token', () => {
    expect(exotelConfigFromEnv({ ...env, EXOTEL_CALLBACK_TOKEN: 'short' } as any)!.statusCallbackUrl).toBeUndefined();
    expect(exotelCallbackToken({ EXOTEL_CALLBACK_TOKEN: 'short' } as any)).toBeUndefined();
  });

  it('writes Indian numbers in E.164', () => {
    expect(toE164India('9876500001')).toBe('+919876500001');
    expect(toE164India('09876500001')).toBe('+919876500001');
    expect(toE164India('91 98765 00001')).toBe('+919876500001');
    expect(toE164India('+91-98765-00001')).toBe('+919876500001');
  });
});
