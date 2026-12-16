import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';
import type { Budget } from '../src/lib/budgets/service';

process.env.TEAM_TIMEZONE = 'Asia/Kolkata';

const budgets = await import('../src/lib/budgets/service');
const { evaluateBudgetAlerts } = await import('../src/lib/budgets/alerts');
const { HttpError } = await import('../src/lib/core/errors');
const { applySchema } = await import('../src/lib/db');

before(seedTeam);
beforeEach(() => db.exec('DELETE FROM budget_rollover_settings; DELETE FROM expense_events; DELETE FROM expenses; DELETE FROM notifications; DELETE FROM budget_alerts; DELETE FROM budgets; DELETE FROM audit_log'));

type Status = 'draft' | 'submitted' | 'approved' | 'rejected' | 'reimbursed';

const insertExpense = db.prepare(`
  INSERT INTO expenses (
    team_id, user_id, amount_paise, original_amount, currency, fx_rate,
    category, merchant, description, spent_on, status, source, created_at, updated_at
  ) VALUES (
    @teamId, @userId, @amountPaise, @amountPaise, 'INR', 1,
    'Food', 'Rollover test', '', @spentOn, @status, 'app', @createdAt, @createdAt
  )
`);

function makeBudget(amount = 10_000) {
  return budgets.saveBudget(members.admin, { category: 'Food', amount });
}

function addSpend(input: { month: string; amountPaise: number; status?: Status; evaluate?: boolean; createdAt?: string; spentOn?: string }) {
  const spentOn = input.spentOn ?? `${input.month}-15`;
  insertExpense.run({
    teamId: members.m4.teamId,
    userId: members.m4.userId,
    amountPaise: input.amountPaise,
    spentOn,
    status: input.status ?? 'approved',
    createdAt: input.createdAt ?? `${spentOn}T12:00:00.000Z`,
  });
  const expense = {
    team_id: members.m4.teamId,
    user_id: members.m4.userId,
    amount_paise: input.amountPaise,
    category: 'Food',
    spent_on: spentOn,
    status: input.status ?? 'approved',
  } as const;
  return input.evaluate ? evaluateBudgetAlerts(expense) : Promise.resolve(0);
}

function setRollover(budgetId: number, enabled: boolean, now = new Date('2026-11-15T12:00:00.000Z')) {
  return budgets.setBudgetRollover(members.admin, budgetId, { enabled }, now);
}

function budgetForMonth(budgetId: number, month: string) {
  const row = db.prepare('SELECT * FROM budgets WHERE id = ?').get(budgetId) as Budget;
  return budgets.withSpend(row, month);
}

describe('budget rollover', () => {
  test('existing budgets remain usable and rollover defaults to off', () => {
    const budgetId = makeBudget();
    addSpend({ month: '2026-12', amountPaise: 250_000 });

    const result = budgetForMonth(budgetId, '2026-12');

    assert.equal(result.rolloverEnabled, false);
    assert.equal(result.rolloverSettingEnabled, false);
    assert.equal(result.rolloverAmountPaise, 0);
    assert.equal(result.effectiveLimitPaise, 1_000_000);
    assert.equal(result.remainingPaise, 750_000);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'budget_rollover_settings'").get() as { count: number }).count, 1);
  });

  test('enabling rollover mid-month starts next month and carries prior underspend', () => {
    const budgetId = makeBudget();
    addSpend({ month: '2026-11', amountPaise: 700_000 });
    const setting = setRollover(budgetId, true);

    const november = budgetForMonth(budgetId, '2026-11');
    const december = budgetForMonth(budgetId, '2026-12');

    assert.deepEqual(setting, { enabled: true, effectiveMonth: '2026-12' });
    assert.equal(november.rolloverEnabled, false);
    assert.equal(november.effectiveLimitPaise, 1_000_000);
    assert.equal(december.rolloverEnabled, true);
    assert.equal(december.rolloverAmountPaise, 300_000);
    assert.equal(december.effectiveLimitPaise, 1_300_000);
  });

  test('disabled rollover keeps the base limit and does not carry underspend', () => {
    const budgetId = makeBudget();
    addSpend({ month: '2026-11', amountPaise: 700_000 });

    const result = budgetForMonth(budgetId, '2026-12');

    assert.equal(result.rolloverAmountPaise, 0);
    assert.equal(result.effectiveLimitPaise, 1_000_000);
  });

  test('previous overspending reduces the next limit and clamps it at zero', async () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true);
    addSpend({ month: '2026-11', amountPaise: 1_200_000 });

    const reduced = budgetForMonth(budgetId, '2026-12');
    assert.equal(reduced.rolloverAmountPaise, -200_000);
    assert.equal(reduced.effectiveLimitPaise, 800_000);

    addSpend({ month: '2026-12', amountPaise: 2_500_000 });
    const zero = budgetForMonth(budgetId, '2027-01');
    assert.equal(zero.rolloverAmountPaise, -1_000_000);
    assert.equal(zero.effectiveLimitPaise, 0);
    assert.equal(zero.remainingPaise, 0);
    await addSpend({ month: '2027-01', amountPaise: 100, evaluate: true });
    const zeroWithSpend = budgetForMonth(budgetId, '2027-01');
    assert.equal(zeroWithSpend.remainingPaise, -100);
    assert.equal(zeroWithSpend.percent, 100);
    assert.equal(zeroWithSpend.state, 'over');
    assert.deepEqual(
      db.prepare('SELECT threshold FROM budget_alerts WHERE month = ? ORDER BY threshold').all('2027-01'),
      [{ threshold: 80 }, { threshold: 100 }],
    );
  });

  test('exact prior budget spending produces no rollover adjustment', () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true);
    addSpend({ month: '2026-11', amountPaise: 1_000_000 });

    const result = budgetForMonth(budgetId, '2026-12');

    assert.equal(result.rolloverAmountPaise, 0);
    assert.equal(result.effectiveLimitPaise, 1_000_000);
  });

  test('only prior base underspend can roll forward, so unused rollover does not compound', () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true);
    addSpend({ month: '2026-11', amountPaise: 700_000 });

    const december = budgetForMonth(budgetId, '2026-12');
    assert.equal(december.effectiveLimitPaise, 1_300_000);
    // December spends nothing. Its 1,000,000 base can roll forward; the
    // unused 300,000 carried into December is not added a second time.
    const january = budgetForMonth(budgetId, '2027-01');
    assert.equal(january.rolloverAmountPaise, 1_000_000);
    assert.equal(january.effectiveLimitPaise, 2_000_000);
  });

  test('pending and rejected claims are excluded while approved and reimbursed claims count', () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true);
    addSpend({ month: '2026-11', amountPaise: 300_000, status: 'approved' });
    addSpend({ month: '2026-11', amountPaise: 200_000, status: 'reimbursed' });
    addSpend({ month: '2026-11', amountPaise: 150_000, status: 'submitted' });
    addSpend({ month: '2026-11', amountPaise: 100_000, status: 'draft' });
    addSpend({ month: '2026-11', amountPaise: 250_000, status: 'rejected' });

    assert.equal(budgetForMonth(budgetId, '2026-12').rolloverAmountPaise, 500_000);
  });

  test('rollover uses spent_on across creation-month boundaries', () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true);
    addSpend({ month: '2026-11', amountPaise: 700_000, createdAt: '2026-12-02T06:10:00.000Z' });
    addSpend({ month: '2026-12', amountPaise: 1_000_000, createdAt: '2026-11-30T18:30:00.000Z' });

    assert.equal(budgetForMonth(budgetId, '2026-12').rolloverAmountPaise, 300_000);
  });

  test('80% and 100% alerts use the effective limit and remain deduplicated', async () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true);
    addSpend({ month: '2026-11', amountPaise: 700_000 });
    // December's effective limit is 13,000 rupees, so 80% is 10,400 rupees.
    await addSpend({ month: '2026-12', amountPaise: 1_039_999, evaluate: true });
    let alerts = db.prepare('SELECT threshold, spent_paise FROM budget_alerts WHERE budget_id = ? AND month = ? ORDER BY threshold').all(budgetId, '2026-12') as { threshold: number; spent_paise: number }[];
    assert.deepEqual(alerts, []);

    await addSpend({ month: '2026-12', amountPaise: 1, evaluate: true });
    await addSpend({ month: '2026-12', amountPaise: 260_000, evaluate: true });
    await evaluateBudgetAlerts({
      team_id: members.m4.teamId,
      user_id: members.m4.userId,
      amount_paise: 260_000,
      category: 'Food',
      spent_on: '2026-12-15',
      status: 'approved',
    });

    alerts = db.prepare('SELECT threshold, spent_paise FROM budget_alerts WHERE budget_id = ? AND month = ? ORDER BY threshold').all(budgetId, '2026-12') as { threshold: number; spent_paise: number }[];
    assert.deepEqual(alerts, [
      { threshold: 80, spent_paise: 1_040_000 },
      { threshold: 100, spent_paise: 1_300_000 },
    ]);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE kind = 'budget.alert'").get() as { count: number }).count, 4);
    assert.equal(budgets.budgetRollover({
      id: budgetId,
      team_id: members.admin.teamId,
      user_id: null,
      category: 'Food',
      amount_paise: 1_000_000,
    }, '2026-12').effectiveLimitPaise, 1_300_000);
  });

  test('rollover follows December-to-January and leap/non-leap month boundaries', () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true, new Date('2026-11-15T12:00:00.000Z'));
    addSpend({ month: '2026-12', amountPaise: 500_000 });
    assert.equal(budgetForMonth(budgetId, '2027-01').effectiveLimitPaise, 1_500_000);

    addSpend({ month: '2027-02', amountPaise: 400_000 });
    assert.equal(budgetForMonth(budgetId, '2027-03').effectiveLimitPaise, 1_600_000);
    addSpend({ month: '2028-02', amountPaise: 600_000 });
    assert.equal(budgetForMonth(budgetId, '2028-03').effectiveLimitPaise, 1_400_000);
  });

  test('February month ends are inclusive in leap and non-leap years', () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true, new Date('2026-12-15T12:00:00.000Z'));
    addSpend({ month: '2027-02', spentOn: '2027-02-28', amountPaise: 400_000 });
    addSpend({ month: '2027-03', spentOn: '2027-03-01', amountPaise: 500_000 });
    assert.equal(budgetForMonth(budgetId, '2027-03').rolloverAmountPaise, 600_000);

    addSpend({ month: '2028-02', spentOn: '2028-02-29', amountPaise: 600_000 });
    addSpend({ month: '2028-03', spentOn: '2028-03-01', amountPaise: 700_000 });
    assert.equal(budgetForMonth(budgetId, '2028-03').rolloverAmountPaise, 400_000);
  });

  test('fractional rupee base and spend remain exact in paise', () => {
    const budgetId = makeBudget(123.45);
    setRollover(budgetId, true);
    addSpend({ month: '2026-11', amountPaise: 9_876 });

    const result = budgetForMonth(budgetId, '2026-12');
    assert.equal(result.rolloverAmountPaise, 2_469);
    assert.equal(result.effectiveLimitPaise, 14_814);
  });

  test('setting changes use the team timezone and take effect the following month', () => {
    const budgetId = makeBudget();
    const beforeLocalMidnight = setRollover(budgetId, true, new Date('2026-11-30T18:29:59.000Z'));
    const afterLocalMidnight = setRollover(budgetId, false, new Date('2026-11-30T18:30:00.000Z'));

    assert.deepEqual(beforeLocalMidnight, { enabled: true, effectiveMonth: '2026-12' });
    assert.deepEqual(afterLocalMidnight, { enabled: false, effectiveMonth: '2027-01' });
    assert.equal(budgetForMonth(budgetId, '2026-12').rolloverEnabled, true);
    assert.equal(budgetForMonth(budgetId, '2027-01').rolloverEnabled, false);
  });

  test('disabling mid-month preserves the current month and disables the next one', () => {
    const budgetId = makeBudget();
    setRollover(budgetId, true, new Date('2026-10-15T12:00:00.000Z'));
    setRollover(budgetId, false, new Date('2026-11-15T12:00:00.000Z'));

    assert.equal(budgetForMonth(budgetId, '2026-11').rolloverEnabled, true);
    assert.equal(budgetForMonth(budgetId, '2026-12').rolloverEnabled, false);
  });

  test('members cannot change settings and malformed values are rejected', () => {
    const budgetId = makeBudget();

    assert.throws(() => budgets.setBudgetRollover(members.m4, budgetId, { enabled: true }), HttpError);
    assert.throws(() => budgets.setBudgetRollover(members.outsider, budgetId, { enabled: true }), HttpError);
    assert.throws(() => budgets.setBudgetRollover(members.admin, budgetId, { enabled: 'yes' }), HttpError);
    assert.equal(budgetForMonth(budgetId, '2026-12').rolloverSettingEnabled, false);
  });

  test('reapplying the schema adds rollover storage without changing existing budgets', () => {
    const budgetId = makeBudget(5_000);
    db.exec('DROP TABLE budget_rollover_settings');

    applySchema(db);

    assert.equal(budgetForMonth(budgetId, '2026-12').effectiveLimitPaise, 500_000);
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'budget_rollover_settings'").get() as { count: number }).count, 1);
  });
});
