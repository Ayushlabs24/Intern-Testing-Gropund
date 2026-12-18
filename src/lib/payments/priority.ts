import { TEAM_TZ, todayIn } from '../core/time';

export const PAYMENT_SLA_DAYS = 7;
export const FOLLOW_UP_INTERVAL_DAYS = 7;

export type PriorityLevel = 'high' | 'medium' | 'low';

export interface PriorityInput {
  ageDays: number;
  overdueDays: number;
  amountPaise: number;
  followUpCount: number;
}

export interface PriorityResult {
  score: number;
  level: PriorityLevel;
  ageDays: number;
  overdueDays: number;
  followUpCount: number;
}

/** Calendar date of an ISO timestamp in the team timezone. */
export function teamDate(iso: string, tz: string = TEAM_TZ): string {
  return todayIn(tz, new Date(iso));
}

export function daysBetween(fromDate: string, toDate: string): number {
  const from = Date.parse(`${fromDate}T00:00:00Z`);
  const to = Date.parse(`${toDate}T00:00:00Z`);
  return Math.max(0, Math.round((to - from) / 86_400_000));
}

export function ageDaysSince(iso: string, today = todayIn()): number {
  return daysBetween(teamDate(iso), today);
}

export function overdueDays(ageDays: number, slaDays = PAYMENT_SLA_DAYS): number {
  return Math.max(0, ageDays - slaDays);
}

/**
 * Higher scores are more urgent. Amount contributes ₹1,000 = 1 point, capped at 30.
 * Follow-ups weigh heavily so repeated chasing rises in the queue.
 */
export function scorePayment(input: PriorityInput): PriorityResult {
  const amountPoints = Math.min(30, Math.floor(input.amountPaise / 100_000));
  const score = input.overdueDays * 4 + input.ageDays * 2 + amountPoints + input.followUpCount * 12;
  let level: PriorityLevel = 'low';
  if (score >= 45 || input.overdueDays >= 7 || input.followUpCount >= 2) level = 'high';
  else if (score >= 20 || input.ageDays >= PAYMENT_SLA_DAYS || input.overdueDays >= 1) level = 'medium';
  return { score, level, ageDays: input.ageDays, overdueDays: input.overdueDays, followUpCount: input.followUpCount };
}

export function isPendingPayment(status: string): boolean {
  return status === 'submitted' || status === 'approved';
}
