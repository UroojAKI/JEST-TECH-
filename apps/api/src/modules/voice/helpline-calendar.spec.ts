import { helplineCalendar, parseIstSlot, slotProblem, suggestSlots, toIstSlot } from './helpline-calendar';

// Monday 7 December 2026, 9:00 AM in India (03:30 UTC).
const NOW = new Date('2026-12-07T03:30:00Z');
const slot = (s: string) => parseIstSlot(s)!;

describe('helpline calendar', () => {
  it('reads and writes India-time slots', () => {
    expect(slot('2026-12-08T11:30').toISOString()).toBe('2026-12-08T06:00:00.000Z');
    expect(toIstSlot(slot('2026-12-08T11:30'))).toBe('2026-12-08T11:30');
    expect(parseIstSlot('2026-11-31T10:00')).toBeNull(); // no 31 November
    expect(parseIstSlot('tomorrow 11')).toBeNull();
  });

  it.each([
    ['2026-12-07T09:30', 'too soon'], // less than an hour away
    ['2026-12-13T11:00', 'closed on Sundays'],
    ['2026-12-08T09:30', 'between 10 AM and 6 PM'],
    ['2026-12-08T18:00', 'between 10 AM and 6 PM'], // last slot is 17:30
    ['2026-12-08T11:15', 'on the hour or half hour'],
    ['2027-01-20T11:00', 'up to 30 days'],
  ])('refuses %s (%s)', (when, why) => {
    expect(slotProblem(slot(when), NOW)).toContain(why);
  });

  it('accepts an open slot unless the advisor already has it', () => {
    expect(slotProblem(slot('2026-12-08T17:30'), NOW)).toBeNull();
    const taken = new Set([slot('2026-12-08T11:00').getTime()]);
    expect(slotProblem(slot('2026-12-08T11:00'), NOW, taken)).toContain('already taken');
  });

  it('suggests the next free times after the one asked for', () => {
    const taken = new Set([slot('2026-12-08T11:30').getTime()]);
    expect(suggestSlots(slot('2026-12-08T11:00'), NOW, taken)).toEqual([
      '2026-12-08T12:00', '2026-12-08T12:30', '2026-12-08T13:00',
    ]);
    expect(suggestSlots(slot('2026-12-12T17:30'), NOW)).toEqual([ // Saturday evening -> Monday morning
      '2026-12-14T10:00', '2026-12-14T10:30', '2026-12-14T11:00',
    ]);
  });

  it('gives today, tomorrow and the bookable days', () => {
    const cal = helplineCalendar(NOW);
    expect(cal.today).toBe('Monday 7 December 2026 (2026-12-07)');
    expect(cal.tomorrow).toBe('Tuesday 8 December 2026 (2026-12-08)');
    expect(cal.appointments.bookable_days[0]).toBe('Monday 7 December 2026 (2026-12-07) - today, from 10:00'); // an hour's notice
    expect(cal.appointments.bookable_days).not.toContainEqual(expect.stringContaining('Sunday'));
    expect(cal.appointments.bookable_days).toHaveLength(10);
    expect(cal.appointments.times.split(', ')).toHaveLength(16); // 10:00 .. 17:30
  });

  it('leaves today out after office hours', () => {
    const evening = new Date('2026-12-07T12:00:00Z'); // 5:30 PM IST
    expect(helplineCalendar(evening).appointments.bookable_days[0]).toBe('Tuesday 8 December 2026 (2026-12-08)');
  });
});
