import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';

// These are calendar dates in the team's timezone; timestamp offsets in the
// fixtures deliberately straddle UTC month boundaries.
process.env.TEAM_TIMEZONE = 'Asia/Kolkata';

const budgets = await import('../src/lib/budgets/service');
const reports = await import('../src/lib/reports/service');

before(seedTeam);
beforeEach(() => db.exec('DELETE FROM expenses'));

const insertExpense = db.prepare(`
  INSERT INTO expenses (
    team_id, user_id, amount_paise, original_amount, currency, fx_rate,
    category, merchant, spent_on, status, created_at, updated_at, decided_at
  ) VALUES (
    @teamId, @userId, @amountPaise, @amountPaise, 'INR', 1,
    'Travel', 'Test merchant', @spentOn, @status, @createdAt, @createdAt, @decidedAt
  )
`);

function addExpense(input: {
  teamId?: number;
  userId?: number;
  amountPaise: number;
  spentOn: string;
  status: string;
  createdAt: string;
  decidedAt?: string;
}) {
  insertExpense.run({
    teamId: input.teamId ?? 1,
    userId: input.userId ?? 3,
    ...input,
    decidedAt: input.decidedAt ?? input.createdAt,
  });
}

const teamTravelBudget = { team_id: 1, user_id: null, category: 'Travel' } as const;

describe('budget and report month calculations', () => {
  test('reproduces the reported December team Travel mismatch', () => {
    addExpense({ amountPaise: 1_845_000, spentOn: '2026-12-03', status: 'approved', createdAt: '2026-12-04T00:00:00.000Z' });
    addExpense({ amountPaise: 278_000, spentOn: '2026-12-05', status: 'reimbursed', createdAt: '2026-12-06T00:00:00.000Z' });
    addExpense({ amountPaise: 1_350_00, userId: 4, spentOn: '2026-12-02', status: 'reimbursed', createdAt: '2026-12-03T04:30:00.000Z' });
    addExpense({ amountPaise: 2_265_000, userId: 2, spentOn: '2026-12-08', status: 'approved', createdAt: '2026-12-09T04:30:00.000Z' });
    // This claim was spent in November but entered in December (seed.ts:88).
    addExpense({ amountPaise: 340_000, spentOn: '2026-11-28', status: 'approved', createdAt: '2026-12-02T06:10:00.000Z' });

    const budgetSpend = budgets.spentAgainst(teamTravelBudget, '2026-12');
    const report = reports.monthlySummary(members.admin, '2026-12');
    const reportTravel = report.byCategory.find((row) => row.category === 'Travel');

    assert.deepEqual(
      { budgetSpend, reportSpend: reportTravel?.totalPaise, reportCount: reportTravel?.count },
      { budgetSpend: 4_523_000, reportSpend: 4_523_000, reportCount: 4 },
    );
  });

  test('excludes draft, submitted, and rejected claims from both totals', () => {
    addExpense({ amountPaise: 100_000, spentOn: '2026-12-10', status: 'draft', createdAt: '2026-12-11T00:00:00.000Z' });
    addExpense({ amountPaise: 200_000, spentOn: '2026-12-11', status: 'submitted', createdAt: '2026-12-12T00:00:00.000Z' });
    addExpense({ amountPaise: 300_000, spentOn: '2026-12-12', status: 'rejected', createdAt: '2026-12-13T00:00:00.000Z' });

    assert.equal(budgets.spentAgainst(teamTravelBudget, '2026-12'), 0);
    assert.equal(reports.monthlySummary(members.admin, '2026-12').totalPaise, 0);
  });

  test('uses spend date instead of claim creation or approval date', () => {
    // November expense submitted/approved during December must stay in November.
    addExpense({ amountPaise: 340_000, spentOn: '2026-11-28', status: 'approved', createdAt: '2026-12-02T06:10:00.000Z', decidedAt: '2026-12-03T02:00:00.000Z' });
    // December expense entered in November and approved in January still counts in December.
    addExpense({ amountPaise: 510_000, spentOn: '2026-12-20', status: 'approved', createdAt: '2026-11-30T18:30:00.000Z', decidedAt: '2027-01-02T00:00:00.000Z' });

    const december = reports.monthlySummary(members.admin, '2026-12');
    const november = reports.monthlySummary(members.admin, '2026-11');

    assert.equal(budgets.spentAgainst(teamTravelBudget, '2026-12'), 510_000);
    assert.equal(december.totalPaise, 510_000);
    assert.equal(november.totalPaise, 340_000);
  });

  test('uses inclusive calendar month boundaries in Asia/Kolkata despite UTC timestamp crossings', () => {
    addExpense({ amountPaise: 100, spentOn: '2026-11-30', status: 'approved', createdAt: '2026-12-01T00:00:00.000Z' });
    addExpense({ amountPaise: 200, spentOn: '2026-12-01', status: 'approved', createdAt: '2026-11-30T18:30:00.000Z' });
    addExpense({ amountPaise: 300, spentOn: '2026-12-31', status: 'reimbursed', createdAt: '2027-01-01T00:00:00.000Z' });
    addExpense({ amountPaise: 400, spentOn: '2027-01-01', status: 'approved', createdAt: '2026-12-31T18:30:00.000Z' });

    assert.equal(budgets.spentAgainst(teamTravelBudget, '2026-12'), 500);
    assert.equal(reports.monthlySummary(members.admin, '2026-12').totalPaise, 500);
  });

  test('keeps spending scoped to the caller team and user permissions', () => {
    addExpense({ amountPaise: 100_000, userId: members.m3.userId, spentOn: '2026-12-03', status: 'approved', createdAt: '2026-12-04T00:00:00.000Z' });
    addExpense({ amountPaise: 200_000, userId: members.m4.userId, spentOn: '2026-12-04', status: 'reimbursed', createdAt: '2026-12-05T00:00:00.000Z' });
    addExpense({ amountPaise: 900_000, teamId: 2, userId: members.outsider.userId, spentOn: '2026-12-05', status: 'approved', createdAt: '2026-12-06T00:00:00.000Z' });

    const personalBudget = { team_id: 1, user_id: members.m3.userId, category: 'Travel' } as const;
    assert.equal(budgets.spentAgainst(teamTravelBudget, '2026-12'), 300_000);
    assert.equal(budgets.spentAgainst(personalBudget, '2026-12'), 100_000);
    assert.equal(reports.monthlySummary(members.admin, '2026-12').totalPaise, 300_000);
    assert.equal(reports.monthlySummary(members.m3, '2026-12').totalPaise, 100_000);
    assert.equal(reports.monthlySummary(members.outsider, '2026-12').totalPaise, 900_000);
  });

  test('returns zero for a month with no counted spending', () => {
    assert.equal(budgets.spentAgainst(teamTravelBudget, '2027-02'), 0);
    const report = reports.monthlySummary(members.admin, '2027-02');
    assert.equal(report.totalPaise, 0);
    assert.equal(report.count, 0);
    assert.deepEqual(report.byCategory, []);
  });
});
