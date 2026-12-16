import { audit } from '../audit/log';
import { requirePermission } from '../auth/permissions';
import { loadMember, type Member } from '../auth/session';
import { CATEGORIES, type Category } from '../core/constants';
import { notFound } from '../core/errors';
import { percentOf, toPaise } from '../core/money';
import { currentMonth, monthBounds } from '../core/time';
import { parse, v } from '../core/validate';
import { db } from '../db';

export interface Budget {
  id: number;
  team_id: number;
  user_id: number | null;
  user_name: string | null;
  category: Category;
  amount_paise: number;
  created_at: string;
}

export interface BudgetWithSpend extends Budget {
  month: string;
  spentPaise: number;
  remainingPaise: number;
  percent: number;
  state: 'ok' | 'warning' | 'over';
}

/** Statuses that count against a budget. */
export const COUNTED_STATUSES = ['approved', 'reimbursed'] as const;

const listStmt = db.prepare(`
  SELECT b.*, u.name AS user_name FROM budgets b
  LEFT JOIN users u ON u.id = b.user_id
  WHERE b.team_id = ?
  ORDER BY b.user_id IS NOT NULL, b.category
`);

const spentStmt = db.prepare(`
  SELECT COALESCE(SUM(amount_paise), 0) AS spent
  FROM expenses
  WHERE team_id = @teamId
    AND category = @category
    AND status IN ('approved', 'reimbursed')
    AND (@userId IS NULL OR user_id = @userId)
    AND spent_on BETWEEN @first AND @last
`);

/** Approved spend that counts against `budget` in `month` (YYYY-MM). */
export function spentAgainst(budget: Pick<Budget, 'team_id' | 'user_id' | 'category'>, month: string): number {
  const { first, last } = monthBounds(month);
<<<<<<< HEAD
  return (spentStmt.get({ teamId: budget.team_id, category: budget.category, userId: budget.user_id, first, last }) as { spent: number }).spent;
=======
  return (spentStmt.get({ teamId: budget.team_id, category: budget.category, userId: budget.user_id, first, last }) as { spent: number })
    .spent;
>>>>>>> fix/chirag-c3
}

export function withSpend(budget: Budget, month: string): BudgetWithSpend {
  const spentPaise = spentAgainst(budget, month);
  const percent = percentOf(spentPaise, budget.amount_paise);
  return {
    ...budget,
    month,
    spentPaise,
    remainingPaise: budget.amount_paise - spentPaise,
    percent,
    state: percent >= 100 ? 'over' : percent >= 80 ? 'warning' : 'ok',
  };
}

export function listBudgets(member: Member, month = currentMonth()): BudgetWithSpend[] {
  const all = listStmt.all(member.teamId) as Budget[];
  const canManage = member.role !== 'member';
  return all
    .filter((b) => canManage || b.user_id === null || b.user_id === member.userId)
    .map((b) => withSpend(b, month));
}

const budgetSchema = v.object({
  category: v.oneOf(CATEGORIES),
  amount: v.number({ positive: true, max: 1_00_00_000 }),
  userId: v.number({ integer: true, positive: true }).optional(),
});

const upsertStmt = db.prepare(`
  INSERT INTO budgets (team_id, user_id, category, amount_paise, created_by)
  VALUES (@teamId, @userId, @category, @amount, @createdBy)
  ON CONFLICT (team_id, user_id, category) DO UPDATE SET amount_paise = excluded.amount_paise
  RETURNING id
`);
const findTeamBudgetStmt = db.prepare('SELECT id FROM budgets WHERE team_id = ? AND user_id IS NULL AND category = ?');
const updateAmountStmt = db.prepare('UPDATE budgets SET amount_paise = ? WHERE id = ?');

export function saveBudget(actor: Member, raw: unknown): number {
  requirePermission(actor, 'budget.manage');
  const input = parse(budgetSchema, raw);
  if (input.userId !== undefined) {
    const target = loadMember(input.userId);
    if (!target || target.teamId !== actor.teamId) throw notFound('Member');
  }
  const amount = toPaise(input.amount);

  // SQLite treats NULLs as distinct in UNIQUE constraints, so team-wide budgets
  // need an explicit lookup instead of ON CONFLICT.
  let id: number;
  if (input.userId === undefined) {
    const existing = findTeamBudgetStmt.get(actor.teamId, input.category) as { id: number } | undefined;
    if (existing) {
      updateAmountStmt.run(amount, existing.id);
      id = existing.id;
    } else {
      id = (upsertStmt.get({ teamId: actor.teamId, userId: null, category: input.category, amount, createdBy: actor.userId }) as { id: number }).id;
    }
  } else {
    id = (upsertStmt.get({ teamId: actor.teamId, userId: input.userId, category: input.category, amount, createdBy: actor.userId }) as { id: number }).id;
  }

  audit(actor, 'budget.save', 'budget', id, { category: input.category, amount, userId: input.userId ?? null });
  return id;
}

const getStmt = db.prepare('SELECT * FROM budgets WHERE id = ?');
const deleteStmt = db.prepare('DELETE FROM budgets WHERE id = ?');
const deleteAlertsStmt = db.prepare('DELETE FROM budget_alerts WHERE budget_id = ?');

export function deleteBudget(actor: Member, id: number): void {
  requirePermission(actor, 'budget.manage');
  const budget = getStmt.get(id) as Budget | undefined;
  if (!budget || budget.team_id !== actor.teamId) throw notFound('Budget');
  db.transaction(() => {
    deleteAlertsStmt.run(id);
    deleteStmt.run(id);
  })();
  audit(actor, 'budget.delete', 'budget', id, { category: budget.category });
}

const matchingStmt = db.prepare(`
  SELECT b.*, NULL AS user_name FROM budgets b
  WHERE b.team_id = ? AND b.category = ? AND (b.user_id IS NULL OR b.user_id = ?)
`);

/** Budgets an expense by `userId` in `category` counts against. */
export function budgetsFor(teamId: number, userId: number, category: string): Budget[] {
  return matchingStmt.all(teamId, category, userId) as Budget[];
}
