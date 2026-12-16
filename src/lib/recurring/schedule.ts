/**
 * Monthly schedule helpers. Dates are plain calendar dates (YYYY-MM-DD) in the
 * team's timezone, so we do all arithmetic in UTC to avoid DST surprises.
 */

function runInMonth(year: number, month: number, scheduledDay: number): string {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(scheduledDay, lastDay))).toISOString().slice(0, 10);
}

/** Put a possibly drifted run date back on its scheduled day within its month. */
export function scheduledRunInMonth(from: string, scheduledDay: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  return runInMonth(d.getUTCFullYear(), d.getUTCMonth(), scheduledDay);
}

/** The run after `from`, clamped to the target month's final day if needed. */
export function nextMonthlyRun(from: string, scheduledDay = Number(from.slice(8, 10))): string {
  const d = new Date(`${from}T00:00:00Z`);
  const nextMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  return runInMonth(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth(), scheduledDay);
}

/** First occurrence on or after a date, retaining the schedule's anchor day. */
export function firstMonthlyRunOnOrAfter(date: string, scheduledDay: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  const thisMonth = runInMonth(d.getUTCFullYear(), d.getUTCMonth(), scheduledDay);
  return thisMonth >= date ? thisMonth : nextMonthlyRun(thisMonth, scheduledDay);
}

export interface UpcomingSchedule {
  start_on: string;
  next_run_on: string;
  end_on: string | null;
  pause_until: string | null;
  skip_next_run: number;
  active: number;
}

/** Return eligible scheduled dates without changing the stored schedule. */
export function nextEligibleRunDates(schedule: UpcomingSchedule, count = 6, today?: string): string[] {
  if (!schedule.active || count <= 0) return [];

  const scheduledDay = Number(schedule.start_on.slice(8, 10));
  let runOn = scheduledRunInMonth(schedule.next_run_on, scheduledDay);
  if (schedule.pause_until && runOn < schedule.pause_until) {
    runOn = firstMonthlyRunOnOrAfter(schedule.pause_until, scheduledDay);
  }

  let skipPending = schedule.skip_next_run === 1;
  const dates: string[] = [];
  while (dates.length < count && (!schedule.end_on || runOn <= schedule.end_on)) {
    if (today && runOn < today) {
      // Overdue dates are due for the daily job, not upcoming preview dates.
      skipPending = false;
    } else if (skipPending) {
      skipPending = false;
    } else {
      dates.push(runOn);
    }
    runOn = nextMonthlyRun(runOn, scheduledDay);
  }
  return dates;
}

/** Every run date from `from` up to and including `until`. */
export function runsBetween(from: string, until: string, max = 24): string[] {
  const dates: string[] = [];
  const scheduledDay = Number(from.slice(8, 10));
  for (let d = from; d <= until && dates.length < max; d = nextMonthlyRun(d, scheduledDay)) dates.push(d);
  return dates;
}

/** Human description, e.g. "Monthly on the 31st". */
export function describeSchedule(startOn: string): string {
  const day = Number(startOn.slice(8, 10));
  const suffix = day % 10 === 1 && day !== 11 ? 'st' : day % 10 === 2 && day !== 12 ? 'nd' : day % 10 === 3 && day !== 13 ? 'rd' : 'th';
  return `Monthly on the ${day}${suffix}`;
}
