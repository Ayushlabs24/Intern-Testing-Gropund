import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';
import type { Category } from '../src/lib/core/constants';
import type { Member } from '../src/lib/auth/session';

const { memberBreakdown, monthlySummary, topCategories } = await import('../src/lib/reports/service');

before(seedTeam);
beforeEach(() => db.exec('DELETE FROM expense_events; DELETE FROM expenses'));

type ClaimStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'reimbursed';

const insertExpense = db.prepare(`
  INSERT INTO expenses (
    team_id, user_id, amount_paise, original_amount, currency, fx_rate,
    category, merchant, description, spent_on, status, source, created_at, updated_at
  ) VALUES (
    @teamId, @userId, @amountPaise, @originalAmount, 'INR', 1,
    @category, 'Report test', '', @spentOn, @status, 'app', @createdAt, @createdAt
  )
`);

function addClaim(input: {
  amountPaise: number;
  category: Category;
  teamId?: number;
  userId?: number;
  spentOn?: string;
  status?: ClaimStatus;
}) {
  const spentOn = input.spentOn ?? '2026-12-15';
  insertExpense.run({
    teamId: input.teamId ?? 1,
    userId: input.userId ?? members.m3.userId,
    amountPaise: input.amountPaise,
    originalAmount: input.amountPaise / 100,
    category: input.category,
    spentOn,
    status: input.status ?? 'approved',
    createdAt: `${spentOn}T12:00:00.000Z`,
  });
}

const december = { from: '2026-12-01', to: '2026-12-31' };

function result(member: Member = members.admin, range = december, limit = 20) {
  return topCategories(member, range.from, range.to, limit);
}

describe('top category reports', () => {
  test('sorts totals of 100, 900, and 1,000 numerically from highest to lowest', () => {
    addClaim({ category: 'Office', amountPaise: 10_000 });
    addClaim({ category: 'Food', amountPaise: 90_000 });
    addClaim({ category: 'Travel', amountPaise: 100_000 });

    assert.deepEqual(result().map((row) => [row.category, row.total]), [
      ['Travel', '1000.00'], ['Food', '900.00'], ['Office', '100.00'],
    ]);
  });

  test('sorts totals of 2, 10, and 100 numerically from highest to lowest', () => {
    addClaim({ category: 'Office', amountPaise: 200 });
    addClaim({ category: 'Food', amountPaise: 1_000 });
    addClaim({ category: 'Travel', amountPaise: 10_000 });

    assert.deepEqual(result().map((row) => [row.category, row.total]), [
      ['Travel', '100.00'], ['Food', '10.00'], ['Office', '2.00'],
    ]);
  });

  test('sorts decimal totals by numeric value, not their formatted text', () => {
    addClaim({ category: 'Office', amountPaise: 1_025 }); // ₹10.25
    addClaim({ category: 'Food', amountPaise: 9_975 }); // ₹99.75
    addClaim({ category: 'Travel', amountPaise: 10_050 }); // ₹100.50

    assert.deepEqual(result().map((row) => [row.category, row.total]), [
      ['Travel', '100.50'], ['Food', '99.75'], ['Office', '10.25'],
    ]);
  });

  test('aggregates claims by category before ranking categories', () => {
    addClaim({ category: 'Travel', amountPaise: 60_000 });
    addClaim({ category: 'Travel', amountPaise: 50_000 });
    addClaim({ category: 'Food', amountPaise: 90_000 });

    const rows = result();
    assert.deepEqual(rows.map((row) => [row.category, row.total, row.count]), [
      ['Travel', '1100.00', 2], ['Food', '900.00', 1],
    ]);
  });

  test('does not require a tie order, but keeps equal totals together at the correct rank', () => {
    addClaim({ category: 'Food', amountPaise: 100_000 });
    addClaim({ category: 'Travel', amountPaise: 100_000 });
    addClaim({ category: 'Office', amountPaise: 90_000 });

    const rows = result();
    assert.deepEqual(rows.map((row) => row.total), ['1000.00', '1000.00', '900.00']);
    assert.deepEqual(rows.slice(0, 2).map((row) => row.category).sort(), ['Food', 'Travel']);
    assert.equal(rows[2].category, 'Office');
  });

  test('returns one row when only one category has spending', () => {
    addClaim({ category: 'Lodging', amountPaise: 123_456 });

    assert.deepEqual(result().map((row) => [row.category, row.total, row.count]), [['Lodging', '1234.56', 1]]);
  });

  test('returns an empty list when there is no counted spending', () => {
    assert.deepEqual(result(), []);
  });

  test('omits categories with no approved or reimbursed spend', () => {
    addClaim({ category: 'Food', amountPaise: 100_000, status: 'draft' });
    addClaim({ category: 'Travel', amountPaise: 200_000, status: 'submitted' });
    addClaim({ category: 'Office', amountPaise: 300_000, status: 'rejected' });

    assert.deepEqual(result(), []);
  });

  test('counts approved and reimbursed claims, but excludes other statuses', () => {
    addClaim({ category: 'Travel', amountPaise: 40_000, status: 'approved' });
    addClaim({ category: 'Travel', amountPaise: 30_000, status: 'reimbursed' });
    addClaim({ category: 'Food', amountPaise: 60_000, status: 'submitted' });
    addClaim({ category: 'Office', amountPaise: 50_000, status: 'draft' });
    addClaim({ category: 'Lodging', amountPaise: 70_000, status: 'rejected' });

    assert.deepEqual(result().map((row) => [row.category, row.total, row.count]), [
      ['Travel', '700.00', 2],
    ]);
  });

  test('uses the requested spend-date month and inclusive date range', () => {
    addClaim({ category: 'Travel', amountPaise: 40_000, spentOn: '2026-12-01' });
    addClaim({ category: 'Travel', amountPaise: 50_000, spentOn: '2026-12-31' });
    addClaim({ category: 'Food', amountPaise: 100_000, spentOn: '2027-01-01' });
    addClaim({ category: 'Office', amountPaise: 90_000, spentOn: '2027-01-15' });
    addClaim({ category: 'Office', amountPaise: 900_000, spentOn: '2026-11-30' });

    assert.deepEqual(result().map((row) => [row.category, row.total]), [['Travel', '900.00']]);
    assert.deepEqual(
      result(members.admin, { from: '2027-01-01', to: '2027-01-31' }).map((row) => row.category),
      ['Food', 'Office'],
    );
  });

  test('keeps reports scoped to the caller team and role', () => {
    addClaim({ category: 'Travel', amountPaise: 50_000, userId: members.m3.userId });
    addClaim({ category: 'Food', amountPaise: 80_000, userId: members.m4.userId });
    addClaim({ category: 'Travel', amountPaise: 900_000, teamId: 2, userId: members.outsider.userId });

    assert.deepEqual(result(members.m3).map((row) => [row.category, row.total]), [['Travel', '500.00']]);
    assert.deepEqual(result(members.admin).map((row) => row.category), ['Food', 'Travel']);
    assert.deepEqual(result(members.owner).map((row) => row.category), ['Food', 'Travel']);
    assert.deepEqual(result(members.outsider).map((row) => [row.category, row.total]), [['Travel', '9000.00']]);
  });

  test('person breakdown filters expenses by team as well as member', () => {
    addClaim({ category: 'Travel', amountPaise: 50_000, teamId: 1, userId: members.m3.userId });
    // Simulate an invalid or historical row whose team_id does not match the user's current team.
    addClaim({ category: 'Travel', amountPaise: 900_000, teamId: 2, userId: members.m3.userId });

    const person = memberBreakdown(members.admin, '2026-12').find((row) => row.userId === members.m3.userId);

    assert.deepEqual(person && { count: person.count, totalPaise: person.totalPaise }, { count: 1, totalPaise: 50_000 });
    assert.equal(monthlySummary(members.admin, '2026-12').totalPaise, 50_000);
  });

  test('person breakdown retains historical spend for a removed team member', () => {
    addClaim({ category: 'Travel', amountPaise: 50_000, teamId: 1, userId: members.m3.userId });
    db.prepare('DELETE FROM team_members WHERE user_id = ?').run(members.m3.userId);

    try {
      const summary = monthlySummary(members.admin, '2026-12');
      const people = memberBreakdown(members.admin, '2026-12');
      const formerMember = people.find((row) => row.userId === members.m3.userId);

      assert.deepEqual(formerMember && { count: formerMember.count, totalPaise: formerMember.totalPaise }, { count: 1, totalPaise: 50_000 });
      assert.equal(people.reduce((sum, row) => sum + row.totalPaise, 0), summary.totalPaise);
    } finally {
      db.prepare("INSERT INTO team_members (user_id, team_id, role) VALUES (?, ?, 'member')").run(members.m3.userId, members.m3.teamId);
    }
  });

  test('applies the result limit after choosing the highest-spending categories', () => {
    addClaim({ category: 'Office', amountPaise: 100_000 }); // ₹1,000
    addClaim({ category: 'Food', amountPaise: 90_000 }); // ₹900
    addClaim({ category: 'Travel', amountPaise: 80_000 }); // ₹800
    addClaim({ category: 'Software', amountPaise: 70_000 }); // ₹700
    addClaim({ category: 'Lodging', amountPaise: 60_000 }); // ₹600
    addClaim({ category: 'Utilities', amountPaise: 50_000 }); // ₹500

    assert.deepEqual(result(members.admin, december, 3).map((row) => [row.category, row.total]), [
      ['Office', '1000.00'], ['Food', '900.00'], ['Travel', '800.00'],
    ]);
  });
});
