import { audit } from '../audit/log';
import { loadMember, type Member } from '../auth/session';
import { CATEGORIES, CURRENCIES } from '../core/constants';
import { notFound } from '../core/errors';
import { log } from '../core/logger';
import { todayIn } from '../core/time';
import { parse, v } from '../core/validate';
import { db } from '../db';
import { createExpense } from '../expenses/service';
import { describeSchedule, nextMonthlyRun, scheduledRunInMonth } from './schedule';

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
  active: number;
  created_at: string;
}

const listStmt = db.prepare('SELECT * FROM recurring_expenses WHERE user_id = ? ORDER BY next_run_on');
const getStmt = db.prepare('SELECT * FROM recurring_expenses WHERE id = ?');

export function listRecurring(member: Member) {
  return (listStmt.all(member.userId) as Recurring[]).map((r) => ({ ...r, schedule: describeSchedule(r.start_on) }));
}

const createSchema = v.object({
  amount: v.number({ positive: true, max: 5_00_000 }),
  currency: v.oneOf(CURRENCIES),
  category: v.oneOf(CATEGORIES),
  merchant: v.string({ min: 1, max: 120 }),
  description: v.string({ max: 500 }).optional(),
  startOn: v.date(),
});

const insertStmt = db.prepare(`
  INSERT INTO recurring_expenses (team_id, user_id, amount, currency, category, merchant, description, start_on, next_run_on)
  VALUES (@teamId, @userId, @amount, @currency, @category, @merchant, @description, @startOn, @startOn)
`);

export function createRecurring(member: Member, raw: unknown): number {
  const input = parse(createSchema, raw);
  const id = Number(
    insertStmt.run({ ...input, description: input.description ?? '', teamId: member.teamId, userId: member.userId })
      .lastInsertRowid,
  );
  audit(member, 'recurring.create', 'recurring', id, { merchant: input.merchant, startOn: input.startOn });
  return id;
}

function loadOwn(member: Member, id: number): Recurring {
  const r = getStmt.get(id) as Recurring | undefined;
  if (!r || r.user_id !== member.userId) throw notFound('Recurring expense');
  return r;
}

const setActiveStmt = db.prepare('UPDATE recurring_expenses SET active = ? WHERE id = ?');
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

const dueStmt = db.prepare('SELECT * FROM recurring_expenses WHERE active = 1 AND next_run_on <= ? ORDER BY id');
const advanceStmt = db.prepare('UPDATE recurring_expenses SET next_run_on = ? WHERE id = ?');

/**
 * Creates a draft claim for every recurring expense that is due on or
 * before `today`, catching up on any missed runs. Run daily by cron.
 */
export async function runDueRecurring(today = todayIn()) {
  const created: { recurringId: number; expenseId: number; spentOn: string }[] = [];
  const failed: { recurringId: number; error: string }[] = [];

  for (const r of dueStmt.all(today) as Recurring[]) {
    const member = loadMember(r.user_id);
    if (!member) {
      log.warn('recurring owner left the team; pausing', { recurringId: r.id });
      setActiveStmt.run(0, r.id);
      continue;
    }

    const scheduledDay = Number(r.start_on.slice(8, 10));
    let runOn = scheduledRunInMonth(r.next_run_on, scheduledDay);
    if (runOn !== r.next_run_on) advanceStmt.run(runOn, r.id);
    if (runOn > today) continue;
    while (runOn <= today) {
      try {
        const expense = await createExpense(
          member,
          {
            amount: r.amount,
            currency: r.currency,
            category: r.category,
            merchant: r.merchant,
            description: r.description || `Recurring · ${describeSchedule(r.start_on)}`,
            spentOn: runOn,
            submit: false,
          },
          { source: 'recurring', recurringId: r.id },
        );
        created.push({ recurringId: r.id, expenseId: expense.id, spentOn: runOn });
      } catch (err) {
        failed.push({ recurringId: r.id, error: (err as Error).message });
        break;
      }
      runOn = nextMonthlyRun(runOn, scheduledDay);
      advanceStmt.run(runOn, r.id);
    }
  }

  log.info('recurring run finished', { today, created: created.length, failed: failed.length });
  return { today, created, failed };
}
