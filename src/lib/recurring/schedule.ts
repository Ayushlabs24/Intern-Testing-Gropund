/**
 * Monthly schedule helpers. Dates are plain calendar dates (YYYY-MM-DD) in the
 * team's timezone, so we do all arithmetic in UTC to avoid DST surprises.
 */

/** The run after `from`: same day of the month, one month later. */
export function nextMonthlyRun(from: string): string {
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

/** Every run date from `from` up to and including `until`. */
export function runsBetween(from: string, until: string, max = 24): string[] {
  const dates: string[] = [];
  for (let d = from; d <= until && dates.length < max; d = nextMonthlyRun(d)) dates.push(d);
  return dates;
}

/** Human description, e.g. "Monthly on the 31st". */
export function describeSchedule(startOn: string): string {
  const day = Number(startOn.slice(8, 10));
  const suffix = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th';
  return `Monthly on the ${day}${suffix}`;
}
