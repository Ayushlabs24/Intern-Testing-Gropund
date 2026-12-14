import { db } from '../db';
import { formatINR, percentOf } from '../core/money';
import { notify } from '../notifications/service';
import { teamApproverIds } from '../teams/service';
import { deliver } from '../webhooks/service';
import type { Expense } from '../expenses/types';
import { budgetsFor, spentAgainst } from './service';

/** Percent-of-budget levels that trigger an alert. */
export const THRESHOLDS = [80, 100] as const;

const alreadyAlertedStmt = db.prepare(
  'SELECT 1 FROM budget_alerts WHERE budget_id = ? AND month = ? AND threshold = ?',
);
const insertAlertStmt = db.prepare(
  'INSERT INTO budget_alerts (budget_id, month, threshold, spent_paise) VALUES (?, ?, ?, ?)',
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
    const pctBefore = percentOf(before, budget.amount_paise);
    const pctAfter = percentOf(after, budget.amount_paise);

    for (const threshold of THRESHOLDS) {
      const crossed = pctBefore < threshold && pctAfter > threshold;
      if (!crossed || alreadyAlertedStmt.get(budget.id, month, threshold)) continue;

      insertAlertStmt.run(budget.id, month, threshold, after);
      raised++;

      const scope = budget.user_id === null ? 'Team' : 'Personal';
      const title = `${scope} ${budget.category} budget ${threshold >= 100 ? 'used up' : `at ${threshold}%`}`;
      const body = `${formatINR(after)} of ${formatINR(budget.amount_paise)} spent in ${month}`;
      const recipients = new Set([...teamApproverIds(budget.team_id), ...(budget.user_id ? [budget.user_id] : [])]);
      for (const uid of recipients) await notify(uid, 'budget.alert', title, body, '/budgets');
      await deliver(budget.team_id, 'budget.alert', {
        budgetId: budget.id,
        category: budget.category,
        scope: scope.toLowerCase(),
        threshold,
        month,
        spentPaise: after,
        budgetPaise: budget.amount_paise,
      });
    }
  }
  return raised;
}

const listAlertsStmt = db.prepare(`
  SELECT a.*, b.category, b.user_id, b.amount_paise AS budget_paise
  FROM budget_alerts a JOIN budgets b ON b.id = a.budget_id
  WHERE b.team_id = ? AND a.month = ?
  ORDER BY a.created_at DESC
`);

export function listAlerts(teamId: number, month: string) {
  return listAlertsStmt.all(teamId, month);
}
