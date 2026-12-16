import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';
import type { Category } from '../src/lib/core/constants';

process.env.TEAM_TIMEZONE = 'Asia/Kolkata';

const budgets = await import('../src/lib/budgets/service');
const { evaluateBudgetAlerts } = await import('../src/lib/budgets/alerts');

before(seedTeam);
beforeEach(() => db.exec('DELETE FROM expense_events; DELETE FROM expenses; DELETE FROM notifications; DELETE FROM budget_alerts; DELETE FROM budgets; DELETE FROM audit_log'));

type ClaimStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'reimbursed';

const insertExpense = db.prepare(`
  INSERT INTO expenses (
    team_id, user_id, amount_paise, original_amount, currency, fx_rate,
    category, merchant, description, spent_on, status, source, created_at, updated_at
  ) VALUES (
    @teamId, @userId, @amountPaise, @originalAmount, 'INR', 1,
    @category, 'Test meal', '', @spentOn, @status, 'app', @createdAt, @createdAt
  )
`);

const alertsForMonth = db.prepare(`
  SELECT budget_id, month, threshold, spent_paise
  FROM budget_alerts
  WHERE month = ?
  ORDER BY budget_id, threshold
`);

function saveBudget(actor: typeof members.admin | typeof members.outsider, category: Category, amount: number, userId?: number) {
  return budgets.saveBudget(actor, { category, amount, userId });
}

async function addClaim(input: {
  amountPaise: number;
  category?: Category;
  teamId?: number;
  userId?: number;
  spentOn?: string;
  status?: ClaimStatus;
  evaluate?: boolean;
}) {
  const spentOn = input.spentOn ?? '2026-12-10';
  const expense = {
    team_id: input.teamId ?? 1,
    user_id: input.userId ?? members.m4.userId,
    amount_paise: input.amountPaise,
    category: input.category ?? 'Food',
    spent_on: spentOn,
    status: input.status ?? 'approved',
  } as const;
  insertExpense.run({
    teamId: expense.team_id,
    userId: expense.user_id,
    amountPaise: expense.amount_paise,
    originalAmount: expense.amount_paise / 100,
    category: expense.category,
    spentOn,
    status: expense.status,
    createdAt: `${spentOn}T12:00:00.000Z`,
  });
  const raised = input.evaluate === false ? 0 : await evaluateBudgetAlerts(expense);
  return { expense, raised };
}

function thresholds(budgetId?: number, month = '2026-12'): number[] {
  const rows = budgetId === undefined
    ? alertsForMonth.all(month) as { threshold: number }[]
    : db.prepare('SELECT threshold FROM budget_alerts WHERE budget_id = ? AND month = ? ORDER BY threshold').all(budgetId, month) as { threshold: number }[];
  return rows.map((row) => row.threshold);
}

describe('budget alert thresholds', () => {
  test('₹7,999.99 does not reach either threshold', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);

    const result = await addClaim({ amountPaise: 799_999 });

    assert.equal(result.raised, 0);
    assert.deepEqual(thresholds(budgetId), []);
  });

  test('exactly ₹8,000 raises the 80% alert', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);

    const result = await addClaim({ amountPaise: 800_000 });

    assert.equal(result.raised, 1);
    assert.deepEqual(thresholds(budgetId), [80]);
  });

  test('spending between 80% and 100% raises only the 80% alert', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);

    await addClaim({ amountPaise: 850_000 });

    assert.deepEqual(thresholds(budgetId), [80]);
  });

  test('₹9,999.99 does not raise the 100% alert even though rounded percent is 100', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);

    await addClaim({ amountPaise: 999_999 });

    assert.deepEqual(thresholds(budgetId), [80]);
  });

  test('exactly ₹10,000 raises both the 80% and 100% alerts', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);

    const result = await addClaim({ amountPaise: 1_000_000 });

    assert.equal(result.raised, 2);
    assert.deepEqual(thresholds(budgetId), [80, 100]);
  });

  test('₹10,000.01 is above the 100% threshold', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);

    await addClaim({ amountPaise: 1_000_001 });

    assert.deepEqual(thresholds(budgetId), [80, 100]);
  });

  test('₹10,400 satisfies the 100% threshold when a claim crosses it', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);
    await addClaim({ amountPaise: 960_000 });

    await addClaim({ amountPaise: 80_000 });

    assert.deepEqual(thresholds(budgetId), [80, 100]);
  });

  test('a single claim jumping from below 80% to above 100% raises both alerts', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);
    await addClaim({ amountPaise: 700_000 });

    const result = await addClaim({ amountPaise: 400_000 });

    assert.equal(result.raised, 2);
    assert.deepEqual(thresholds(budgetId), [80, 100]);
  });

  test('repeated evaluations of the same crossing do not duplicate alerts', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);
    const { expense, raised } = await addClaim({ amountPaise: 850_000 });

    const repeatedRaised = await evaluateBudgetAlerts(expense);
    const rows = db.prepare('SELECT threshold FROM budget_alerts WHERE budget_id = ? AND month = ? ORDER BY threshold').all(budgetId, '2026-12') as { threshold: number }[];
    const noticeCount = (db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE kind = 'budget.alert'").get() as { count: number }).count;

    assert.equal(raised, 1);
    assert.equal(repeatedRaised, 0);
    assert.deepEqual(rows.map((row) => row.threshold), [80]);
    assert.equal(noticeCount, 2); // one 80% notice to each team approver
  });

  test('overlapping alert evaluations insert one alert and notify once per recipient', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);
    const { expense } = await addClaim({ amountPaise: 850_000, evaluate: false });

    const results = await Promise.all([evaluateBudgetAlerts(expense), evaluateBudgetAlerts(expense)]);
    const alertCount = (db.prepare('SELECT COUNT(*) AS count FROM budget_alerts WHERE budget_id = ? AND month = ?').get(budgetId, '2026-12') as { count: number }).count;
    const noticeCount = (db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE kind = 'budget.alert'").get() as { count: number }).count;

    assert.equal(results.reduce((sum, count) => sum + count, 0), 1);
    assert.equal(alertCount, 1);
    assert.equal(noticeCount, 2);
  });

  test('approved and reimbursed claims count, while other statuses do not', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 10_000);
    await addClaim({ amountPaise: 400_000, status: 'approved', evaluate: false });
    await addClaim({ amountPaise: 300_000, status: 'reimbursed', evaluate: false });
    await addClaim({ amountPaise: 100_000, status: 'draft', evaluate: false });
    await addClaim({ amountPaise: 50_000, status: 'submitted', evaluate: false });
    await addClaim({ amountPaise: 49_999, status: 'rejected', evaluate: false });

    await addClaim({ amountPaise: 150_000, status: 'approved' });

    assert.deepEqual(thresholds(budgetId), [80]);
    const alert = db.prepare('SELECT spent_paise FROM budget_alerts WHERE budget_id = ? AND month = ? AND threshold = 80').get(budgetId, '2026-12') as { spent_paise: number };
    assert.equal(alert.spent_paise, 850_000);
  });

  test('uses paise comparisons with decimal claims and a different budget limit', async () => {
    const budgetId = saveBudget(members.admin, 'Food', 123.45);
    await addClaim({ amountPaise: 9_876 });

    assert.deepEqual(thresholds(budgetId), [80]);

    await addClaim({ amountPaise: 2_469 });

    assert.deepEqual(thresholds(budgetId), [80, 100]);
  });

  test('keeps alerts independent by budget, category, team, and month', async () => {
    const foodTeam = saveBudget(members.admin, 'Food', 10_000);
    const foodPersonal = saveBudget(members.admin, 'Food', 1_900, members.m3.userId);
    const travelTeam = saveBudget(members.admin, 'Travel', 20_000);
    const otherTeamFood = saveBudget(members.outsider, 'Food', 10_000);

    await addClaim({ amountPaise: 850_000, userId: members.m4.userId });
    await addClaim({ amountPaise: 200_000, userId: members.m3.userId });
    await addClaim({ amountPaise: 1_040_000, spentOn: '2027-01-10', userId: members.m4.userId });
    await addClaim({ amountPaise: 1_040_000, teamId: 2, userId: members.outsider.userId });
    await addClaim({ amountPaise: 1_700_000, category: 'Travel', userId: members.m4.userId });
    await addClaim({ amountPaise: 4_000_00, category: 'Travel', userId: members.m4.userId });

    assert.deepEqual(thresholds(foodTeam), [80, 100]);
    assert.deepEqual(thresholds(foodTeam, '2027-01'), [80, 100]);
    assert.deepEqual(thresholds(foodPersonal), [80, 100]);
    assert.deepEqual(thresholds(travelTeam), [80, 100]);
    assert.deepEqual(thresholds(otherTeamFood), [80, 100]);
    assert.equal((db.prepare('SELECT COUNT(*) AS count FROM budget_alerts').get() as { count: number }).count, 10);
  });

  test('notifies team approvers and the personal budget owner, but not unrelated members', async () => {
    saveBudget(members.admin, 'Food', 10_000);
    saveBudget(members.admin, 'Food', 1_900, members.m3.userId);

    await addClaim({ amountPaise: 160_000, userId: members.m3.userId });
    await addClaim({ amountPaise: 40_000, userId: members.m3.userId });

    const recipients = db.prepare("SELECT user_id, COUNT(*) AS count FROM notifications WHERE kind = 'budget.alert' GROUP BY user_id ORDER BY user_id").all() as { user_id: number; count: number }[];
    assert.deepEqual(recipients, [
      { user_id: 1, count: 2 },
      { user_id: 2, count: 2 },
      { user_id: 3, count: 2 },
    ]);
  });
});
