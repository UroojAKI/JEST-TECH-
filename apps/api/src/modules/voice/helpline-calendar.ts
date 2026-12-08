/**
 * Office hours and appointment slots for the AI helpline, in India time (IST).
 *
 * A slot is written "YYYY-MM-DDTHH:MM" in IST, which is how the bot sends and reads it.
 * Pure functions: the service passes in "now" and the times already taken.
 */

export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export const HELPLINE_HOURS = {
  label: 'Monday to Saturday, 10 AM to 6 PM',
  openDays: [1, 2, 3, 4, 5, 6], // Monday..Saturday (Date.getUTCDay of the IST-shifted time)
  fromHour: 10,
  untilHour: 18, // last slot starts at 17:30
  slotMinutes: 30,
  minLeadMinutes: 60, // no appointment sooner than an hour from now
  maxDaysAhead: 30,
};

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];
const SLOT_RX = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The same instant, shifted so that its UTC fields read as IST wall-clock time. */
const ist = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS);
const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-12-08T11:30" (IST) -> the real instant, or null if it is not a valid slot string. */
export function parseIstSlot(value: string): Date | null {
  const m = SLOT_RX.exec(value ?? '');
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const utc = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(utc);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59) {
    return null; // e.g. 31 November
  }
  return new Date(utc - IST_OFFSET_MS);
}

export function toIstSlot(d: Date): string {
  const t = ist(d);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
}

/** "Tuesday 8 December 2026 (2026-12-08)": the bot reads the words and books with the ISO date. */
export function istDayLabel(d: Date): string {
  const t = ist(d);
  const iso = toIstSlot(d).slice(0, 10);
  return `${DAYS[t.getUTCDay()]} ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()} (${iso})`;
}

/** Why this slot cannot be booked, in a sentence the bot can pass on; null if it can. */
export function slotProblem(slot: Date, now: Date, taken: Set<number> = new Set()): string | null {
  const h = HELPLINE_HOURS;
  if (slot.getTime() < now.getTime() + h.minLeadMinutes * 60_000) return 'That time has passed or is too soon.';
  if (slot.getTime() > now.getTime() + h.maxDaysAhead * 86_400_000) {
    return `Appointments can be booked up to ${h.maxDaysAhead} days ahead.`;
  }
  const t = ist(slot);
  if (!h.openDays.includes(t.getUTCDay())) return 'The office is closed on Sundays.';
  const minutes = t.getUTCHours() * 60 + t.getUTCMinutes();
  if (minutes < h.fromHour * 60 || minutes >= h.untilHour * 60 || t.getUTCMinutes() % h.slotMinutes !== 0) {
    return 'Appointments are between 10 AM and 6 PM, on the hour or half hour.';
  }
  if (taken.has(slot.getTime())) return 'That time is already taken.';
  return null;
}

/** The next free slots after a time (the requested one, or now), as slot strings. */
export function suggestSlots(after: Date, now: Date, taken: Set<number> = new Set(), count = 3): string[] {
  const step = HELPLINE_HOURS.slotMinutes * 60_000;
  // Strictly after the requested time; IST is a whole number of half hours from UTC, so the grids line up.
  const from = after.getTime() > now.getTime() ? after.getTime() + 1 : now.getTime();
  let t = Math.ceil(from / step) * step;
  const out: string[] = [];
  const end = now.getTime() + HELPLINE_HOURS.maxDaysAhead * 86_400_000;
  for (; out.length < count && t <= end; t += step) {
    if (!slotProblem(new Date(t), now, taken)) out.push(toIstSlot(new Date(t)));
  }
  return out;
}

/** The dates the bot needs to understand "today", "tomorrow" and "Tuesday" and to book. */
export function helplineCalendar(now: Date) {
  const days: string[] = [];
  const today = suggestSlots(now, now, new Set(), 1).filter((s) => s.startsWith(toIstSlot(now).slice(0, 10)));
  if (today.length) days.push(`${istDayLabel(now)} - today, from ${today[0].slice(11)}`);
  for (let i = 1; days.length < 10 && i <= HELPLINE_HOURS.maxDaysAhead; i++) {
    const d = new Date(now.getTime() + i * 86_400_000);
    if (HELPLINE_HOURS.openDays.includes(ist(d).getUTCDay())) days.push(istDayLabel(d));
  }
  const times: string[] = [];
  for (let m = HELPLINE_HOURS.fromHour * 60; m < HELPLINE_HOURS.untilHour * 60; m += HELPLINE_HOURS.slotMinutes) {
    times.push(`${Math.floor(m / 60)}:${pad(m % 60)}`);
  }
  return {
    today: istDayLabel(now),
    tomorrow: istDayLabel(new Date(now.getTime() + 86_400_000)),
    appointments: { office_hours: HELPLINE_HOURS.label, bookable_days: days, times: times.join(', ') },
  };
}
