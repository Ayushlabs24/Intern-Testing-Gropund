import { audit } from '../audit/log';
import { loadMember, type Member } from '../auth/session';
import { CATEGORIES, CURRENCIES } from '../core/constants';
import { badRequest, notFound } from '../core/errors';
import { log } from '../core/logger';
import { todayIn } from '../core/time';
import { parse, v } from '../core/validate';
import { db, tx } from '../db';
import { convertToPaise } from '../fx/rates';
import { insertRecurringExpense, recordCreated } from '../expenses/repo';
import { describeSchedule, firstMonthlyRunOnOrAfter, nextEligibleRunDates, nextMonthlyRun, scheduledRunInMonth } from './schedule';

export interface Recurring {
  id: number;
  team_id: number;
  user_id: number;
  amount: number;
  currency: string;
  category: string;
  merchant: string;
  description: string;
  start_on: string;
  next_run_on: string;
  end_on: string | null;
  pause_until: string | null;
  skip_next_run: number;
  active: number;
  created_at: string;
}

const listStmt = db.prepare('SELECT * FROM recurring_expenses WHERE team_id = ? AND user_id = ? ORDER BY next_run_on');
const getStmt = db.prepare('SELECT * FROM recurring_expenses WHERE id = ?');
const updateEndStmt = db.prepare('UPDATE recurring_expenses SET end_on = ? WHERE id = ?');
const updateSkipStmt = db.prepare('UPDATE recurring_expenses SET skip_next_run = ? WHERE id = ?');
const updatePauseStmt = db.prepare('UPDATE recurring_expenses SET pause_until = ?, next_run_on = ? WHERE id = ?');

export function listRecurring(member: Member) {
  const today = todayIn();
  return (listStmt.all(member.teamId, member.userId) as Recurring[]).map((r) => ({
    ...r,
    schedule: describeSchedule(r.start_on),
    nextRunDates: nextEligibleRunDates(r, 6, today),
    displayStatus: displayStatus(r, today),
  }));
}

const createSchema = v.object({
  amount: v.number({ positive: true, max: 5_00_000 }),
  currency: v.oneOf(CURRENCIES),
  category: v.oneOf(CATEGORIES),
  merchant: v.string({ min: 1, max: 120 }),
  description: v.string({ max: 500 }).optional(),
  startOn: v.date(),
  endOn: v.date().optional(),
});

const insertStmt = db.prepare(`
  INSERT INTO recurring_expenses (team_id, user_id, amount, currency, category, merchant, description, start_on, next_run_on, end_on)
  VALUES (@teamId, @userId, @amount, @currency, @category, @merchant, @description, @startOn, @startOn, @endOn)
`);

export function createRecurring(member: Member, raw: unknown): number {
  const input = parse(createSchema, raw);
  if (input.endOn && input.endOn < input.startOn) throw badRequest('endOn must be on or after startOn');
  const id = Number(
    insertStmt.run({ ...input, endOn: input.endOn ?? null, description: input.description ?? '', teamId: member.teamId, userId: member.userId })
      .lastInsertRowid,
  );
  audit(member, 'recurring.create', 'recurring', id, { merchant: input.merchant, startOn: input.startOn, endOn: input.endOn ?? null });
  return id;
}

function loadOwn(member: Member, id: number): Recurring {
  const r = getStmt.get(id) as Recurring | undefined;
  if (!r || r.user_id !== member.userId || r.team_id !== member.teamId) throw notFound('Recurring expense');
  return r;
}

function displayStatus(recurring: Recurring, today: string): string {
  const next = scheduledRunInMonth(recurring.next_run_on, Number(recurring.start_on.slice(8, 10)));
  if (recurring.end_on && next > recurring.end_on) return 'ended';
  if (!recurring.active) return 'paused';
  if (recurring.pause_until && today < recurring.pause_until) return `paused until ${recurring.pause_until}`;
  if (recurring.skip_next_run) return 'skip pending';
  return 'active';
}

export function setEndDate(member: Member, id: number, raw: unknown): void {
  const recurring = loadOwn(member, id);
  const endOn = raw === null ? null : parse(v.date(), raw);
  if (endOn && endOn < recurring.start_on) throw badRequest('endOn must be on or after startOn');
  updateEndStmt.run(endOn, id);
  audit(member, 'recurring.end_date.update', 'recurring', id, { endOn });
}

/** A repeated request leaves one pending skip; it does not queue extra skips. */
export function setSkipNextRun(member: Member, id: number, enabled: boolean): void {
  const recurring = loadOwn(member, id);
  const value = enabled ? 1 : 0;
  if (recurring.skip_next_run === value) return;
  updateSkipStmt.run(value, id);
  audit(member, enabled ? 'recurring.skip_next' : 'recurring.skip.cancel', 'recurring', id);
}

/** pause_until is the first calendar date on which a scheduled run is eligible again. */
export function setPauseUntil(member: Member, id: number, raw: unknown): void {
  const recurring = loadOwn(member, id);
  const pauseUntil = raw === null ? null : parse(v.date(), raw);
  const today = todayIn();
  if (pauseUntil && pauseUntil < today) throw badRequest('pauseUntil must be today or a future date');

  let nextRun = scheduledRunInMonth(recurring.next_run_on, Number(recurring.start_on.slice(8, 10)));
  if (pauseUntil === null && recurring.pause_until) {
    const firstAfterResume = firstMonthlyRunOnOrAfter(today, Number(recurring.start_on.slice(8, 10)));
    if (nextRun < firstAfterResume) nextRun = firstAfterResume;
  }
  updatePauseStmt.run(pauseUntil, nextRun, id);
  audit(member, pauseUntil ? 'recurring.pause_until' : 'recurring.pause_until.clear', 'recurring', id, { pauseUntil });
}

const setActiveStmt = db.prepare('UPDATE recurring_expenses SET active = ? WHERE id = ?');
const finishSeriesStmt = db.prepare(`
  UPDATE recurring_expenses SET active = 0, next_run_on = @nextRun, skip_next_run = 0
  WHERE id = @id AND next_run_on = @expected AND active = 1
`);
export function setActive(member: Member, id: number, active: boolean): void {
  loadOwn(member, id);
  setActiveStmt.run(active ? 1 : 0, id);
  audit(member, active ? 'recurring.resume' : 'recurring.pause', 'recurring', id);
}

const deleteStmt = db.prepare('DELETE FROM recurring_expenses WHERE id = ?');
export function deleteRecurring(member: Member, id: number): void {
  loadOwn(member, id);
  deleteStmt.run(id);
  audit(member, 'recurring.delete', 'recurring', id);
}

const dueStmt = db.prepare(`
  SELECT id FROM recurring_expenses
  WHERE active = 1 AND (next_run_on <= @today OR (end_on IS NOT NULL AND next_run_on > end_on))
  ORDER BY id
`);
const normalizeCursorStmt = db.prepare('UPDATE recurring_expenses SET next_run_on = ? WHERE id = ? AND next_run_on = ? AND active = 1');
const advanceCursorStmt = db.prepare(`
  UPDATE recurring_expenses SET next_run_on = @nextRun, skip_next_run = @skipNext
  WHERE id = @id AND next_run_on = @expected AND active = 1
`);

type CursorDecision =
  | { kind: 'retry' | 'wait' | 'ended' | 'advanced' }
  | { kind: 'create'; series: Recurring; runOn: string; nextRun: string };

/** Normalize a cursor, consume pause/skip dates, or claim the next occurrence. */
function inspectCursor(id: number, today: string): CursorDecision {
  return tx(() => {
    const series = getStmt.get(id) as Recurring | undefined;
    if (!series || !series.active) return { kind: 'ended' };

    const scheduledDay = Number(series.start_on.slice(8, 10));
    const runOn = scheduledRunInMonth(series.next_run_on, scheduledDay);
    if (runOn !== series.next_run_on) {
      normalizeCursorStmt.run(runOn, id, series.next_run_on);
      return { kind: 'retry' };
    }
    if (series.end_on && runOn > series.end_on) {
      finishSeriesStmt.run({ id, expected: series.next_run_on, nextRun: runOn });
      return { kind: 'ended' };
    }
    if (runOn > today) return { kind: 'wait' };

    if (series.pause_until && runOn < series.pause_until) {
      const resumeRun = firstMonthlyRunOnOrAfter(series.pause_until, scheduledDay);
      if (series.end_on && resumeRun > series.end_on) {
        finishSeriesStmt.run({ id, expected: runOn, nextRun: resumeRun });
        return { kind: 'ended' };
      }
      const changed = advanceCursorStmt.run({ id, expected: runOn, nextRun: resumeRun, skipNext: series.skip_next_run }).changes;
      return changed === 1 ? { kind: 'advanced' } : { kind: 'retry' };
    }

    if (series.skip_next_run) {
      const nextRun = nextMonthlyRun(runOn, scheduledDay);
      if (series.end_on && nextRun > series.end_on) {
        finishSeriesStmt.run({ id, expected: runOn, nextRun });
        return { kind: 'ended' };
      }
      const changed = advanceCursorStmt.run({ id, expected: runOn, nextRun, skipNext: 0 }).changes;
      return changed === 1 ? { kind: 'advanced' } : { kind: 'retry' };
    }

    return { kind: 'create', series, runOn, nextRun: nextMonthlyRun(runOn, scheduledDay) };
  });
}

/** Create the occurrence and move its cursor in one SQLite transaction. */
async function createOccurrence(id: number, expectedRun: string, nextRun: string, today: string) {
  const snapshot = getStmt.get(id) as Recurring | undefined;
  if (!snapshot) return { kind: 'retry' as const };
  const { paise, rate } = await convertToPaise(snapshot.amount, snapshot.currency as (typeof CURRENCIES)[number]);

  return tx(() => {
    const series = getStmt.get(id) as Recurring | undefined;
    if (!series || !series.active || series.next_run_on !== expectedRun) return { kind: 'retry' as const };

    const scheduledDay = Number(series.start_on.slice(8, 10));
    const runOn = scheduledRunInMonth(series.next_run_on, scheduledDay);
    if (runOn !== expectedRun || runOn > today || (series.end_on && runOn > series.end_on)
      || (series.pause_until && runOn < series.pause_until) || series.skip_next_run) {
      return { kind: 'retry' as const };
    }

    const member = loadMember(series.user_id);
    if (!member || member.teamId !== series.team_id) {
      log.warn('recurring owner left the team; pausing', { recurringId: series.id });
      setActiveStmt.run(0, series.id);
      return { kind: 'ended' as const };
    }

    const occurrenceKey = `${series.id}:${runOn}`;
    const occurrence = insertRecurringExpense({
      teamId: series.team_id,
      userId: series.user_id,
      amountPaise: paise,
      originalAmount: series.amount,
      currency: series.currency,
      fxRate: rate,
      category: series.category,
      merchant: series.merchant,
      description: series.description || `Recurring · ${describeSchedule(series.start_on)}`,
      spentOn: runOn,
      source: 'recurring',
      recurringId: series.id,
      occurrenceKey,
    });
    if (occurrence.created) recordCreated(occurrence.id, series.user_id);

    const changed = advanceCursorStmt.run({
      id: series.id,
      expected: runOn,
      nextRun,
      skipNext: series.skip_next_run,
    }).changes;
    if (changed !== 1) throw new Error('Recurring schedule changed while creating a claim');

    if (occurrence.created) {
      audit(
        { teamId: series.team_id, userId: series.user_id },
        'expense.create',
        'expense',
        occurrence.id,
        { amount: paise, category: series.category },
      );
    }

    return { kind: occurrence.created ? 'created' as const : 'existing' as const, expenseId: occurrence.id, runOn, series, paise };
  });
}

/** Creates due drafts, catches up eligible missed dates, and skips paused dates. */
export async function runDueRecurring(today = todayIn()) {
  const created: { recurringId: number; expenseId: number; spentOn: string }[] = [];
  const failed: { recurringId: number; error: string }[] = [];

  for (const row of dueStmt.all({ today }) as { id: number }[]) {
    while (true) {
      try {
        const decision = inspectCursor(row.id, today);
        if (decision.kind === 'wait' || decision.kind === 'ended') break;
        if (decision.kind === 'advanced') continue;
        if (decision.kind === 'retry') continue;
        if (decision.kind !== 'create') continue;

        const outcome = await createOccurrence(row.id, decision.runOn, decision.nextRun, today);
        if (outcome.kind === 'retry') continue;
        if (outcome.kind === 'ended') break;
        if (outcome.kind === 'created') {
          created.push({ recurringId: row.id, expenseId: outcome.expenseId, spentOn: outcome.runOn });
        }
      } catch (err) {
        failed.push({ recurringId: row.id, error: (err as Error).message });
        break;
      }
    }
  }

  log.info('recurring run finished', { today, created: created.length, failed: failed.length });
  return { today, created, failed };
}
