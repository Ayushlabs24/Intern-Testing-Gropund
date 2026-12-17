export const TEAM_TZ = process.env.TEAM_TIMEZONE ?? 'Asia/Kolkata';

const ymd = (tz: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });

/** Today's date (YYYY-MM-DD) in the given timezone. */
export function todayIn(tz: string = TEAM_TZ, now: Date = new Date()): string {
  return ymd(tz).format(now);
}

/** Current month (YYYY-MM) in the given timezone. */
export function currentMonth(tz: string = TEAM_TZ, now: Date = new Date()): string {
  return todayIn(tz, now).slice(0, 7);
}

export function isMonth(value: string | undefined): value is string {
  return !!value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** "2026-12" -> { first: "2026-12-01", last: "2026-12-31" } */
export function monthBounds(month: string): { first: string; last: string } {
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${month}-01`, last: `${month}-${String(lastDay).padStart(2, '0')}` };
}

/** Convert YYYY-MM-DD 00:00:00 in `tz` to a UTC ISO-8601 string. */
function midnightUtcIso(year: number, month: number, day: number, tz: string): string {
  const guess = Date.UTC(year, month - 1, day, 0, 0, 0);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(guess));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const h = get('hour') === 24 ? 0 : get('hour');
  const localAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), h, get('minute'), get('second'));
  return new Date(guess - (localAsUtc - guess)).toISOString();
}

/** Half-open [fromIso, toIso) UTC bounds for a calendar month in `tz`. */
export function monthBoundsUtcIso(month: string, tz: string = TEAM_TZ): { fromIso: string; toIso: string } {
  const [y, m] = month.split('-').map(Number);
  const [ny, nm] = addMonthsToMonth(month, 1).split('-').map(Number);
  return { fromIso: midnightUtcIso(y, m, 1, tz), toIso: midnightUtcIso(ny, nm, 1, tz) };
}

/** Half-open [fromIso, toIso) UTC bounds for a calendar day (YYYY-MM-DD) in `tz`. */
export function dayBoundsUtcIso(day: string = todayIn(TEAM_TZ), tz: string = TEAM_TZ): { fromIso: string; toIso: string } {
  const [y, m, d] = day.split('-').map(Number);
  const [ny, nm, nd] = addDays(day, 1).split('-').map(Number);
  return { fromIso: midnightUtcIso(y, m, d, tz), toIso: midnightUtcIso(ny, nm, nd, tz) };
}

/** Shift a YYYY-MM month by n months. */
export function addMonthsToMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** The last `count` months ending at `month`, oldest first. */
export function monthsEndingAt(month: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addMonthsToMonth(month, i - count + 1));
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function formatMonthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}
