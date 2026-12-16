import { db } from '../db';
import { formatINR } from '../core/money';
import type { Category } from '../core/constants';
import { notify } from '../notifications/service';
import { teamApproverIds } from '../teams/service';
import type { Expense } from '../expenses/types';
import { budgetRollover, budgetsFor, spentAgainst } from './service';

/** Percent-of-budget levels that trigger an alert. */
export const THRESHOLDS = [80, 100] as const;

const insertAlertStmt = db.prepare(
  `INSERT INTO budget_alerts (budget_id, month, threshold, spent_paise)
   SELECT @budgetId, @month, @threshold, @spentPaise
   WHERE NOT EXISTS (
     SELECT 1 FROM budget_alerts
     WHERE budget_id = @budgetId AND month = @month AND threshold = @threshold
   )`,
);

/**
 * Called after a claim is approved. Raises an alert for each threshold the
 * claim pushed a budget across.
 */
export async function evaluateBudgetAlerts(
  expense: Pick<Expense, 'team_id' | 'user_id' | 'category' | 'amount_paise' | 'spent_on' | 'status'>,
): Promise<number> {
  const month = expense.spent_on.slice(0, 7);
  let raised = 0;

  for (const budget of budgetsFor(expense.team_id, expense.user_id, expense.category)) {
    const after = spentAgainst(budget, month);
    const before = after - expense.amount_paise;
    const effectiveLimit = budgetRollover(budget, month).effectiveLimitPaise;

    for (const threshold of THRESHOLDS) {
      const target = effectiveLimit * threshold;
      const crossed = effectiveLimit === 0
        ? after > 0
        : before * 100 < target && after * 100 >= target;
      if (!crossed) continue;

      const inserted = insertAlertStmt.run({ budgetId: budget.id, month, threshold, spentPaise: after });
      if (inserted.changes === 0) continue;
      raised++;

      const scope = budget.user_id === null ? 'Team' : 'Personal';
      const title = `${scope} ${budget.category} budget ${threshold >= 100 ? 'used up' : `at ${threshold}%`}`;
      const body = `${formatINR(after)} of ${formatINR(effectiveLimit)} spent in ${month}`;
      const recipients = new Set([...teamApproverIds(budget.team_id), ...(budget.user_id ? [budget.user_id] : [])]);
      for (const uid of recipients) await notify(uid, 'budget.alert', title, body, '/budgets');
    }
  }
  return raised;
}

const listAlertsStmt = db.prepare(`
  SELECT a.*, b.id AS budget_id, b.team_id, b.amount_paise, b.category, b.user_id
  FROM budget_alerts a JOIN budgets b ON b.id = a.budget_id
  WHERE b.team_id = ? AND a.month = ?
  ORDER BY a.created_at DESC
`);

export function listAlerts(teamId: number, month: string) {
  return (listAlertsStmt.all(teamId, month) as {
    budget_id: number;
    team_id: number;
    amount_paise: number;
    category: Category;
    user_id: number | null;
    [key: string]: unknown;
  }[]).map((alert) => ({
    ...alert,
    budget_paise: budgetRollover({
      id: alert.budget_id,
      team_id: alert.team_id,
      user_id: alert.user_id,
      category: alert.category,
      amount_paise: alert.amount_paise,
    }, month).effectiveLimitPaise,
  }));
}
