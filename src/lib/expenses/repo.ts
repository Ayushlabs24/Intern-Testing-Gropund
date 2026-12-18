import { db, nowIso } from '../db';
import { PAGE_SIZE } from '../core/constants';
import { decodeCursor, encodeCursor } from '../core/cursor';
import type { Expense, ExpenseEvent, ExpenseFilters, ExpenseStatus } from './types';

const SELECT_EXPENSE = `
  SELECT e.*, u.name AS user_name, d.name AS decided_by_name
  FROM expenses e
  JOIN users u ON u.id = e.user_id
  LEFT JOIN users d ON d.id = e.decided_by
`;

/** SQL for each optional filter, in the order they are applied. */
const FILTER_SQL = {
  userId: 'e.user_id = ?',
  status: 'e.status = ?',
  category: 'e.category = ?',
  from: 'e.spent_on >= ?',
  to: 'e.spent_on <= ?',
} as const;

const getStmt = db.prepare(`${SELECT_EXPENSE} WHERE e.id = ?`);

export function getExpense(id: number): Expense | undefined {
  return getStmt.get(id) as Expense | undefined;
}

const insertStmt = db.prepare(`
  INSERT INTO expenses (team_id, user_id, amount_paise, original_amount, currency, fx_rate, category,
                        merchant, description, spent_on, status, source, recurring_id, created_at, updated_at)
  VALUES (@teamId, @userId, @amountPaise, @originalAmount, @currency, @fxRate, @category,
          @merchant, @description, @spentOn, 'draft', @source, @recurringId, @now, @now)
`);

export function insertExpense(row: {
  teamId: number;
  userId: number;
  amountPaise: number;
  originalAmount: number;
  currency: string;
  fxRate: number;
  category: string;
  merchant: string;
  description: string;
  spentOn: string;
  source?: 'app' | 'recurring' | 'import';
  recurringId?: number | null;
}): number {
  const info = insertStmt.run({ source: 'app', recurringId: null, ...row, now: nowIso() });
  return Number(info.lastInsertRowid);
}

const EDITABLE_COLUMNS = ['amount_paise', 'original_amount', 'currency', 'fx_rate', 'category', 'merchant', 'description', 'spent_on'] as const;
type EditableColumn = (typeof EDITABLE_COLUMNS)[number];

export function updateExpenseFields(id: number, fields: Partial<Record<EditableColumn, string | number>>): void {
  const entries = Object.entries(fields).filter(([k]) => (EDITABLE_COLUMNS as readonly string[]).includes(k));
  if (entries.length === 0) return;
  const sets = entries.map(([k]) => `${k} = ?`).join(', ');
  db.prepare(`UPDATE expenses SET ${sets}, updated_at = ? WHERE id = ?`).run(...entries.map(([, v]) => v), nowIso(), id);
}

const setStatusStmt = db.prepare(`
  UPDATE expenses SET
    status = @status,
    submitted_at  = CASE WHEN @status = 'submitted' THEN @now ELSE submitted_at END,
    decided_by    = CASE WHEN @status IN ('approved', 'rejected') THEN @actorId ELSE decided_by END,
    decided_at    = CASE WHEN @status IN ('approved', 'rejected') THEN @now ELSE decided_at END,
    decision_note = CASE WHEN @status IN ('approved', 'rejected') THEN @note ELSE decision_note END,
    reimbursed_at = CASE WHEN @status = 'reimbursed' THEN @now ELSE reimbursed_at END,
    updated_at = @now
  WHERE id = @id
`);
const insertEventStmt = db.prepare(`
  INSERT INTO expense_events (expense_id, actor_id, from_status, to_status, note, created_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);

/** Moves an expense to `to` and records the event. Caller validates the transition. */
export function recordTransition(
  expense: Pick<Expense, 'id' | 'status'>,
  to: ExpenseStatus,
  actorId: number,
  note: string | null = null,
): void {
  const now = nowIso();
  setStatusStmt.run({ id: expense.id, status: to, actorId, note, now });
  insertEventStmt.run(expense.id, actorId, expense.status, to, note, now);
}

export function recordCreated(expenseId: number, actorId: number): void {
  insertEventStmt.run(expenseId, actorId, null, 'draft', null, nowIso());
}

const eventsStmt = db.prepare(`
  SELECT ev.*, u.name AS actor_name FROM expense_events ev
  JOIN users u ON u.id = ev.actor_id
  WHERE ev.expense_id = ? ORDER BY ev.id
`);
export function listEvents(expenseId: number): ExpenseEvent[] {
  return eventsStmt.all(expenseId) as ExpenseEvent[];
}

const deleteStmt = db.prepare('DELETE FROM expenses WHERE id = ?');
const deleteEventsStmt = db.prepare('DELETE FROM expense_events WHERE expense_id = ?');
export function deleteExpenseRow(id: number): void {
  db.prepare('DELETE FROM payment_follow_up_responses WHERE expense_id = ?').run(id);
  db.prepare('DELETE FROM payment_follow_ups WHERE expense_id = ?').run(id);
  db.prepare('DELETE FROM payment_history WHERE expense_id = ?').run(id);
  db.prepare('DELETE FROM payment_priorities WHERE expense_id = ?').run(id);
  deleteEventsStmt.run(id);
  deleteStmt.run(id);
}

/**
 * Filtered, cursor-paginated list. Newest spend first; ties broken by id so
 * pages never overlap.
 */
export function searchExpenses(filters: ExpenseFilters, limit = PAGE_SIZE) {
  const clauses: string[] = ['e.team_id = ?'];
  const params: unknown[] = [filters.teamId];

  // Bind each filter's SQL and its parameter in the same loop so the ?
  // placeholders stay aligned with FILTER_SQL's key order (status before
  // category). Building clauses from one object and params from another used
  // to swap status/category when both were set, which emptied the result set.
  const values = {
    userId: filters.userId,
    status: filters.status,
    category: filters.category,
    from: filters.from,
    to: filters.to,
  };

  for (const [key, sql] of Object.entries(FILTER_SQL)) {
    const value = values[key as keyof typeof values];
    if (value !== undefined) {
      clauses.push(sql);
      params.push(value);
    }
  }

  if (filters.q) {
    clauses.push('(e.merchant LIKE ? OR e.description LIKE ?)');
    const like = `%${filters.q}%`;
    params.push(like, like);
  }

  const where = clauses.join(' AND ');
  const total = (db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(e.amount_paise), 0) AS sum FROM expenses e WHERE ${where}`).get(...params) as {
    n: number;
    sum: number;
  });

  const pageClauses = [...clauses];
  const pageParams = [...params];
  if (filters.cursor) {
    const [spentOn, id] = decodeCursor<[string, number]>(filters.cursor, 2);
    pageClauses.push('(e.spent_on < ? OR (e.spent_on = ? AND e.id < ?))');
    pageParams.push(spentOn, spentOn, id);
  }

  const rows = db
    .prepare(`${SELECT_EXPENSE} WHERE ${pageClauses.join(' AND ')} ORDER BY e.spent_on DESC, e.id DESC LIMIT ?`)
    .all(...pageParams, limit) as Expense[];

  const last = rows[rows.length - 1];
  return {
    items: rows,
    total: total.n,
    totalPaise: total.sum,
    nextCursor: rows.length === limit && last ? encodeCursor([last.spent_on, last.id]) : null,
  };
}
