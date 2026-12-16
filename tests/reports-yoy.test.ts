import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { NextRequest } from 'next/server';
import { db, members, seedTeam } from './helpers';

process.env.TEAM_TIMEZONE = 'America/Los_Angeles';

// Count real better-sqlite3 statement executions made by the handler and its services.
const executedSql: string[] = [];
const originalPrepare = db.prepare.bind(db);
const instrumentedDb = db as unknown as { prepare: (sql: string) => ReturnType<typeof db.prepare> };
instrumentedDb.prepare = (sql) => {
  const statement = originalPrepare(sql);
  return new Proxy(statement, {
    get(target, property, receiver) {
      if (['all', 'get', 'run', 'iterate'].includes(String(property))) {
        const method = Reflect.get(target, property, target) as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => {
          executedSql.push(sql);
          return method.apply(target, args);
        };
      }
      return Reflect.get(target, property, receiver);
    },
  }) as typeof statement;
};

const { loadMember } = await import('../src/lib/auth/session');
const { yearOverYear } = await import('../src/lib/reports/service');
const { createYearOverYearHandler } = await import('../src/app/api/reports/yoy/handler');
const { unauthorized } = await import('../src/lib/core/errors');
const { currentMonth, TEAM_TZ } = await import('../src/lib/core/time');

before(seedTeam);
beforeEach(() => {
  db.exec('DELETE FROM expense_events; DELETE FROM expenses');
  executedSql.length = 0;
});

const insertExpense = db.prepare(`
  INSERT INTO expenses (
    team_id, user_id, amount_paise, original_amount, currency, fx_rate,
    category, merchant, description, spent_on, status, source, created_at, updated_at
  ) VALUES (
    @teamId, @userId, @amountPaise, @originalAmount, 'INR', 1,
    @category, 'Test merchant', '', @spentOn, @status, 'app', @createdAt, @createdAt
  )
`);

type Status = 'draft' | 'submitted' | 'approved' | 'rejected' | 'reimbursed';

function addClaim(input: {
  category: string;
  amountPaise: number;
  spentOn: string;
  teamId?: number;
  userId?: number;
  status?: Status;
  createdAt?: string;
}) {
  insertExpense.run({
    teamId: input.teamId ?? 1,
    userId: input.userId ?? members.m3.userId,
    amountPaise: input.amountPaise,
    originalAmount: input.amountPaise / 100,
    category: input.category,
    spentOn: input.spentOn,
    status: input.status ?? 'approved',
    createdAt: input.createdAt ?? `${input.spentOn}T12:00:00.000Z`,
  });
}

function handlerFor(userId: number) {
  return createYearOverYearHandler(async () => {
    const member = loadMember(userId);
    if (!member) throw unauthorized();
    return member;
  });
}

async function requestReport(userId: number, month?: string) {
  const suffix = month === undefined ? '' : `?month=${encodeURIComponent(month)}`;
  const response = await handlerFor(userId)(
    new NextRequest(`http://localhost/api/reports/yoy${suffix}`),
    { params: Promise.resolve({}) },
  );
  return { response, body: await response.json() as Awaited<ReturnType<typeof yearOverYear>> };
}

describe('year-over-year reports', () => {
  test('calculates increases, decreases, equal spending and paise-accurate changes', () => {
    addClaim({ category: 'Travel', amountPaise: 1_000_001, spentOn: '2025-12-05' });
    addClaim({ category: 'Travel', amountPaise: 1_500_002, spentOn: '2026-12-05' });
    addClaim({ category: 'Food', amountPaise: 800_000, spentOn: '2025-12-10' });
    addClaim({ category: 'Food', amountPaise: 600_000, spentOn: '2026-12-10' });
    addClaim({ category: 'Office', amountPaise: 123, spentOn: '2025-12-20' });
    addClaim({ category: 'Office', amountPaise: 123, spentOn: '2026-12-20' });
    addClaim({ category: 'Software', amountPaise: 3, spentOn: '2025-12-21' });
    addClaim({ category: 'Software', amountPaise: 4, spentOn: '2026-12-21' });

    const report = yearOverYear(members.admin, '2026-12');
    const travel = report.categories.find((row) => row.category === 'Travel');
    const food = report.categories.find((row) => row.category === 'Food');
    const office = report.categories.find((row) => row.category === 'Office');
    const software = report.categories.find((row) => row.category === 'Software');

    assert.deepEqual(report.month, '2026-12');
    assert.deepEqual(report.previousMonth, '2025-12');
    assert.deepEqual(travel && [travel.previousPaise, travel.currentPaise, travel.changePaise, travel.percentageChange], [1_000_001, 1_500_002, 500_001, 50]);
    assert.deepEqual(food && [food.previousPaise, food.currentPaise, food.changePaise, food.percentageChange], [800_000, 600_000, -200_000, -25]);
    assert.deepEqual(office && [office.changePaise, office.percentageChange], [0, 0]);
    assert.deepEqual(software && [software.changePaise, software.percentageChange], [1, 33.33]);
  });

  test('shows categories exclusive to either year with new and -100% cases', () => {
    addClaim({ category: 'Travel', amountPaise: 300_000, spentOn: '2026-12-10' });
    addClaim({ category: 'Office', amountPaise: 400_000, spentOn: '2025-12-10' });

    const { categories } = yearOverYear(members.admin, '2026-12');

    assert.deepEqual(categories.map((row) => [row.category, row.previousPaise, row.currentPaise, row.changePaise, row.percentageChange]), [
      ['Travel', 0, 300_000, 300_000, 'new'],
      ['Office', 400_000, 0, -400_000, -100],
    ]);
  });

  test('returns an empty category list and a zero total with a safe 0% change', () => {
    const report = yearOverYear(members.admin, '2026-12');

    assert.deepEqual(report.categories, []);
    assert.deepEqual(report.total, { previousPaise: 0, currentPaise: 0, changePaise: 0, percentageChange: 0 });
  });

  test('handles one entirely empty comparison month and calculates total percentage from totals', () => {
    addClaim({ category: 'Food', amountPaise: 100, spentOn: '2026-12-01' });
    addClaim({ category: 'Travel', amountPaise: 300, spentOn: '2026-12-02' });

    const { categories, total } = yearOverYear(members.admin, '2026-12');

    assert.ok(categories.every((row) => row.previousPaise === 0 && row.percentageChange === 'new'));
    assert.deepEqual(total, { previousPaise: 0, currentPaise: 400, changePaise: 400, percentageChange: 'new' });
  });

  test('calculates overall totals independently instead of averaging category percentages', () => {
    addClaim({ category: 'Food', amountPaise: 100_000, spentOn: '2025-12-01' });
    addClaim({ category: 'Food', amountPaise: 200_000, spentOn: '2026-12-01' });
    addClaim({ category: 'Travel', amountPaise: 900_000, spentOn: '2025-12-02' });
    addClaim({ category: 'Travel', amountPaise: 800_000, spentOn: '2026-12-02' });

    const report = yearOverYear(members.admin, '2026-12');

    assert.deepEqual(report.total, { previousPaise: 1_000_000, currentPaise: 1_000_000, changePaise: 0, percentageChange: 0 });
    assert.notEqual(report.total.percentageChange, 50);
  });

  test('sorts by current numeric amount descending and category alphabetically for ties', () => {
    addClaim({ category: 'Travel', amountPaise: 2_000, spentOn: '2026-12-01' });
    addClaim({ category: 'Office', amountPaise: 10_000, spentOn: '2026-12-02' });
    addClaim({ category: 'Food', amountPaise: 10_000, spentOn: '2026-12-03' });
    addClaim({ category: 'Lodging', amountPaise: 900, spentOn: '2026-12-04' });

    assert.deepEqual(yearOverYear(members.admin, '2026-12').categories.map((row) => row.category), ['Food', 'Office', 'Travel', 'Lodging']);
  });

  test('counts only approved and reimbursed claims using spent_on, not created_at', () => {
    addClaim({ category: 'Food', amountPaise: 10_001, spentOn: '2025-12-31', createdAt: '2026-01-01T00:00:00.000Z', status: 'approved' });
    addClaim({ category: 'Food', amountPaise: 20_002, spentOn: '2026-12-01', createdAt: '2025-11-30T00:00:00.000Z', status: 'reimbursed' });
    addClaim({ category: 'Travel', amountPaise: 500_000, spentOn: '2026-12-05', status: 'submitted' });
    addClaim({ category: 'Office', amountPaise: 600_000, spentOn: '2025-12-05', status: 'rejected' });
    addClaim({ category: 'Lodging', amountPaise: 700_000, spentOn: '2026-11-30', status: 'approved' });

    const report = yearOverYear(members.admin, '2026-12');

    assert.deepEqual(report.categories.map((row) => [row.category, row.previousPaise, row.currentPaise]), [['Food', 10_001, 20_002]]);
  });

  test('includes dates at month ends and excludes adjacent months at year boundaries', () => {
    addClaim({ category: 'Travel', amountPaise: 100, spentOn: '2025-12-01' });
    addClaim({ category: 'Travel', amountPaise: 200, spentOn: '2025-12-31' });
    addClaim({ category: 'Travel', amountPaise: 300, spentOn: '2026-12-01' });
    addClaim({ category: 'Travel', amountPaise: 400, spentOn: '2026-12-31' });
    addClaim({ category: 'Travel', amountPaise: 900, spentOn: '2025-11-30' });
    addClaim({ category: 'Travel', amountPaise: 800, spentOn: '2027-01-01' });

    const row = yearOverYear(members.admin, '2026-12').categories[0];

    assert.deepEqual([row.previousPaise, row.currentPaise], [300, 700]);
  });

  test('compares February 2024 with February 2023 and includes February 29 only in 2024', () => {
    addClaim({ category: 'Food', amountPaise: 100, spentOn: '2023-02-28' });
    addClaim({ category: 'Food', amountPaise: 200, spentOn: '2024-02-28' });
    addClaim({ category: 'Food', amountPaise: 300, spentOn: '2024-02-29' });
    addClaim({ category: 'Food', amountPaise: 900, spentOn: '2024-03-01' });

    const row = yearOverYear(members.admin, '2024-02').categories[0];

    assert.deepEqual([row.previousPaise, row.currentPaise], [100, 500]);
  });

  test('compares February 2025 with leap February 2024 using each month’s own last date', () => {
    addClaim({ category: 'Office', amountPaise: 100, spentOn: '2024-02-29' });
    addClaim({ category: 'Office', amountPaise: 200, spentOn: '2025-02-28' });
    addClaim({ category: 'Office', amountPaise: 900, spentOn: '2025-03-01' });

    const row = yearOverYear(members.admin, '2025-02').categories[0];

    assert.deepEqual([row.previousPaise, row.currentPaise], [100, 200]);
  });

  test('uses team-local calendar dates for spend periods', () => {
    assert.equal(TEAM_TZ, 'America/Los_Angeles');
    addClaim({ category: 'Food', amountPaise: 100, spentOn: '2025-11-30', createdAt: '2025-12-01T00:00:00.000Z' });
    addClaim({ category: 'Food', amountPaise: 200, spentOn: '2025-12-01', createdAt: '2025-11-30T08:00:00.000Z' });

    const row = yearOverYear(members.admin, '2026-12').categories[0];

    assert.deepEqual([row.previousPaise, row.currentPaise], [200, 0]);
  });

  test('limits members to their own team claims and their own user id', () => {
    addClaim({ category: 'Food', amountPaise: 100, spentOn: '2025-12-01', userId: members.m3.userId });
    addClaim({ category: 'Travel', amountPaise: 200, spentOn: '2025-12-01', userId: members.m4.userId });
    addClaim({ category: 'Office', amountPaise: 900, spentOn: '2025-12-01', teamId: 2, userId: members.m3.userId });
    addClaim({ category: 'Software', amountPaise: 800, spentOn: '2025-12-01', teamId: 2, userId: members.outsider.userId });

    assert.deepEqual(yearOverYear(members.m3, '2026-12').categories.map((row) => row.category), ['Food']);
    assert.deepEqual(yearOverYear(members.admin, '2026-12').categories.map((row) => row.category), ['Food', 'Travel']);
    assert.deepEqual(yearOverYear(members.owner, '2026-12').categories.map((row) => row.category), ['Food', 'Travel']);
    assert.deepEqual(yearOverYear(members.outsider, '2026-12').categories.map((row) => row.category), ['Office', 'Software']);
  });

  test('validates malformed months and defaults a missing month to TEAM_TIMEZONE current month', async () => {
    for (const month of ['2026-00', '2026-13', '2026-2', '2026-12-extra', 'garbage']) {
      const { response } = await requestReport(members.admin.userId, month);
      assert.equal(response.status, 400, month);
    }

    const { response, body } = await requestReport(members.admin.userId);
    assert.equal(response.status, 200);
    assert.equal(body.month, currentMonth());
  });

  test('returns unauthorized when the session lookup rejects the request', async () => {
    const handler = createYearOverYearHandler(async () => { throw unauthorized(); });
    const response = await handler(new NextRequest('http://localhost/api/reports/yoy?month=2026-12'), { params: Promise.resolve({}) });

    assert.equal(response.status, 401);
  });

  test('executes exactly one aggregate query plus one session query, regardless of category count', async () => {
    addClaim({ category: 'Food', amountPaise: 100, spentOn: '2026-12-01' });
    addClaim({ category: 'Travel', amountPaise: 100, spentOn: '2025-12-01' });
    executedSql.length = 0;

    await requestReport(members.admin.userId, '2026-12');

    assert.equal(executedSql.length, 2);
    assert.equal(executedSql.filter((sql) => sql.includes('year-over-year category aggregation')).length, 1);

    addClaim({ category: 'Lodging', amountPaise: 100, spentOn: '2026-12-02' });
    addClaim({ category: 'Office', amountPaise: 100, spentOn: '2026-12-03' });
    addClaim({ category: 'Software', amountPaise: 100, spentOn: '2026-12-04' });
    addClaim({ category: 'Utilities', amountPaise: 100, spentOn: '2026-12-05' });
    executedSql.length = 0;

    await requestReport(members.admin.userId, '2026-12');

    assert.equal(executedSql.length, 2);
    assert.equal(executedSql.filter((sql) => sql.includes('year-over-year category aggregation')).length, 1);
  });

  test('keeps every category and total calculation in integer paise', () => {
    addClaim({ category: 'Travel', amountPaise: 1, spentOn: '2025-12-01' });
    addClaim({ category: 'Travel', amountPaise: 2, spentOn: '2026-12-01' });

    const report = yearOverYear(members.admin, '2026-12');
    const totalPercentage: number | string = report.total.percentageChange;

    assert.deepEqual(report.categories[0], {
      category: 'Travel', previousPaise: 1, currentPaise: 2, changePaise: 1, percentageChange: 100,
    });
    assert.deepEqual(report.total, { previousPaise: 1, currentPaise: 2, changePaise: 1, percentageChange: 100 });
    assert.ok(JSON.stringify(report).indexOf('NaN') === -1);
    assert.ok(JSON.stringify(report).indexOf('Infinity') === -1);
    assert.ok(report.categories.every((row) => typeof row.percentageChange === 'string' || Number.isFinite(row.percentageChange)));
    assert.ok(totalPercentage === 'new' || Number.isFinite(totalPercentage));
  });
});
