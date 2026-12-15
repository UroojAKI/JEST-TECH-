import { mapExotelCall } from './exotel-call-sync.service';
import { fromExotelTime, toExotelTime } from './exotel.client';

// Shapes as Exotel's call list returns them (Calls.json?details=true); numbers are made up.
const EXOPHONE = '08046808081';

function call(overrides: Record<string, unknown> = {}) {
  return {
    Sid: 'sid-1',
    DateCreated: '2026-12-15 09:29:53',
    StartTime: '2026-12-15 09:29:53',
    EndTime: '2026-12-15 09:30:32',
    PhoneNumber: EXOPHONE,
    Status: 'completed',
    Direction: 'inbound',
    From: '09000000069',
    To: '09000000252',
    Duration: 39,
    RecordingUrl: 'https://recordings.exotel.com/x.mp3',
    Details: { ConversationDuration: 20, Leg1Status: 'completed', Leg2Status: 'completed' },
    ...overrides,
  } as any;
}

describe('mapExotelCall (Exotel call list → Call Logs)', () => {
  it('incoming call an agent answered: connected, customer → agent, talk time, recording', () => {
    expect(mapExotelCall(call())).toEqual({
      callSid: 'sid-1',
      callType: 'INBOUND',
      callOutcome: 'CONNECTED',
      callStatus: 'completed',
      customerNumber: '09000000069',
      agentNumber: '09000000252',
      durationSeconds: 20,
      createdAt: new Date('2026-12-15T03:59:53.000Z'),
      startedAt: new Date('2026-12-15T03:59:53.000Z'),
      endedAt: new Date('2026-12-15T04:00:32.000Z'),
      recordingUrl: 'https://recordings.exotel.com/x.mp3',
    });
  });

  it('incoming call where agents rang but nobody answered is MISSED (Exotel still says "completed")', () => {
    const m = mapExotelCall(
      call({ Duration: 90, RecordingUrl: null, Details: { ConversationDuration: 0, Leg1Status: 'completed', Leg2Status: 'canceled' } }),
    )!;
    expect(m.callType).toBe('INBOUND');
    expect(m.callOutcome).toBe('NO_ANSWER');
    expect(m.callStatus).toBe('missed');
    expect(m.durationSeconds).toBe(0);
  });

  it('incoming call that never reached an agent (To = our ExoPhone) is missed, with no agent', () => {
    const m = mapExotelCall(
      call({ To: EXOPHONE, Duration: 6, RecordingUrl: null, Details: { ConversationDuration: 0, Leg1Status: 'completed', Leg2Status: '' } }),
    )!;
    expect(m.callOutcome).toBe('NO_ANSWER');
    expect(m.agentNumber).toBeNull();
    expect(m.customerNumber).toBe('09000000069');
  });

  it('outgoing call (agent dialled out): agent → customer', () => {
    const m = mapExotelCall(
      call({ Direction: 'outbound-dial', From: '09000000116', To: '09000000399', Details: { ConversationDuration: 333 } }),
    )!;
    expect(m).toMatchObject({
      callType: 'OUTBOUND',
      callOutcome: 'CONNECTED',
      agentNumber: '09000000116',
      customerNumber: '09000000399',
      durationSeconds: 333,
    });
  });

  it('outgoing call results: no answer, busy, failed', () => {
    const outgoing = (Status: string) =>
      mapExotelCall(call({ Direction: 'outbound-api', Status, RecordingUrl: null, Details: { ConversationDuration: 0 } }))!;
    expect(outgoing('no-answer').callOutcome).toBe('NO_ANSWER');
    expect(outgoing('busy').callOutcome).toBe('BUSY');
    expect(outgoing('failed').callOutcome).toBe('FAILED');
    expect(outgoing('canceled').callOutcome).toBe('FAILED');
  });

  it('a recording is kept only when the people actually talked', () => {
    const m = mapExotelCall(call({ Details: { ConversationDuration: 0 } }))!;
    expect(m.recordingUrl).toBeNull();
  });

  it('skips calls that are still running, and calls without an id', () => {
    expect(mapExotelCall(call({ Status: 'in-progress' }))).toBeNull();
    expect(mapExotelCall(call({ Status: 'ringing' }))).toBeNull();
    expect(mapExotelCall(call({ Sid: '' }))).toBeNull();
  });

  it('works when Exotel sends no leg details (treated as not connected)', () => {
    const m = mapExotelCall(call({ Details: null }))!;
    expect(m.callOutcome).toBe('NO_ANSWER');
  });
});

describe('Exotel times (Indian time)', () => {
  it('reads and writes "YYYY-MM-DD HH:mm:ss" in IST', () => {
    const d = fromExotelTime('2026-12-15 09:29:53')!;
    expect(d.toISOString()).toBe('2026-12-15T03:59:53.000Z');
    expect(toExotelTime(d)).toBe('2026-12-15 09:29:53');
    expect(fromExotelTime('not a time')).toBeUndefined();
    expect(fromExotelTime(undefined)).toBeUndefined();
  });
});
