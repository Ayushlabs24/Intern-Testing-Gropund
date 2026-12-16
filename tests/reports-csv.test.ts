import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { NextRequest } from 'next/server';
import { db, members, seedTeam } from './helpers';

process.env.TEAM_TIMEZONE = 'America/Los_Angeles';

const { csvRupees, csvTextCell, monthlyReportCsv } = await import('../src/lib/reports/csv');
const { monthlySummary, memberBreakdown } = await import('../src/lib/reports/service');
const { createReportExportHandler } = await import('../src/app/api/reports/export/handler');
const { unauthorized } = await import('../src/lib/core/errors');
const { currentMonth, TEAM_TZ } = await import('../src/lib/core/time');

before(seedTeam);
beforeEach(() => {
  db.exec('DELETE FROM expense_events; DELETE FROM expenses');
  db.prepare('UPDATE users SET name = ? WHERE id = 1').run('Owner One');
  db.prepare('UPDATE users SET name = ? WHERE id = 2').run('Admin Two');
  db.prepare('UPDATE users SET name = ? WHERE id = 3').run('Member Three');
  db.prepare('UPDATE users SET name = ? WHERE id = 4').run('Member Four');
});

const insertExpense = db.prepare(`
  INSERT INTO expenses (
    team_id, user_id, amount_paise, original_amount, currency, fx_rate,
    category, merchant, description, spent_on, status, source, created_at, updated_at
  ) VALUES (
    @teamId, @userId, @amountPaise, @originalAmount, 'INR', 1,
    @category, @merchant, @description, @spentOn, @status, 'app', @createdAt, @createdAt
  )
`);

type Status = 'draft' | 'submitted' | 'approved' | 'rejected' | 'reimbursed';

function addClaim(input: {
  teamId?: number;
  userId?: number;
  category?: string;
  amountPaise: number;
  spentOn: string;
  createdAt?: string;
  status?: Status;
  merchant?: string;
  description?: string;
}) {
  insertExpense.run({
    teamId: input.teamId ?? 1,
    userId: input.userId ?? members.m3.userId,
    amountPaise: input.amountPaise,
    originalAmount: input.amountPaise / 100,
    category: input.category ?? 'Food',
    merchant: input.merchant ?? 'Test merchant',
    description: input.description ?? '',
    spentOn: input.spentOn,
    status: input.status ?? 'approved',
    createdAt: input.createdAt ?? `${input.spentOn}T12:00:00.000Z`,
  });
}

function exportFor(member: typeof members.admin | typeof members.owner | typeof members.m3 | typeof members.outsider, month = '2026-12') {
  const handler = createReportExportHandler(async () => member);
  const request = new NextRequest(`http://localhost/api/reports/export?month=${encodeURIComponent(month)}`);
  return handler(request, { params: Promise.resolve({}) });
}

describe('monthly report CSV', () => {
  test('admins get both sections, numeric amounts and totals matching report services', async () => {
    addClaim({ userId: members.m3.userId, category: 'Travel', amountPaise: 123_45, spentOn: '2026-12-01' });
    addClaim({ userId: members.m4.userId, category: 'Food', amountPaise: 500_00, spentOn: '2026-12-31', status: 'reimbursed' });

    const response = await exportFor(members.admin);
    const csv = await response.text();
    const summary = monthlySummary(members.admin, '2026-12');
    const peopleTotal = memberBreakdown(members.admin, '2026-12').reduce((sum, person) => sum + person.totalPaise, 0);

    assert.equal(response.status, 200);
    assert.match(csv, /Spend by category/);
    assert.match(csv, /Spend by person/);
    assert.match(csv, /"Travel",1,123\.45/);
    assert.match(csv, /"Food",1,500\.00/);
    assert.ok(csv.includes(`"Total",,${csvRupees(summary.totalPaise)}`));
    assert.equal(peopleTotal, summary.totalPaise);
    assert.ok(csv.includes(`"Total",,${csvRupees(peopleTotal)}`));
    assert.match(csv, /"Member Three",1,123\.45/);
    assert.match(csv, /"Member Four",1,500\.00/);
  });

  test('owners receive authorized team data in the same two sections', async () => {
    addClaim({ userId: members.m3.userId, amountPaise: 250_00, spentOn: '2026-12-10' });

    const response = await exportFor(members.owner);
    const csv = await response.text();

    assert.equal(response.status, 200);
    assert.match(csv, /Spend by category/);
    assert.match(csv, /Spend by person/);
    assert.match(csv, /"Member Three",1,250\.00/);
  });

  test('members receive only their own category totals and no person section', async () => {
    addClaim({ userId: members.m3.userId, category: 'Travel', amountPaise: 300_00, spentOn: '2026-12-10' });
    addClaim({ userId: members.m4.userId, category: 'Food', amountPaise: 900_00, spentOn: '2026-12-11' });

    const response = await exportFor(members.m3);
    const csv = await response.text();
    const personalSummary = monthlySummary(members.m3, '2026-12');

    assert.match(csv, /Spend by category/);
    assert.doesNotMatch(csv, /Spend by person/);
    assert.match(csv, /"Travel",1,300\.00/);
    assert.doesNotMatch(csv, /"Food"/);
    assert.doesNotMatch(csv, /Member Four/);
    assert.ok(csv.includes(`"Total",,${csvRupees(personalSummary.totalPaise)}`));
  });

  test('export handler returns an authentication error for an anonymous request', async () => {
    const handler = createReportExportHandler(async () => { throw unauthorized(); });
    const request = new NextRequest('http://localhost/api/reports/export?month=2026-12');

    const response = await handler(request, { params: Promise.resolve({}) });

    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'unauthorized');
  });

  test('team data stays isolated and unknown teams cannot export another team', async () => {
    addClaim({ userId: members.m3.userId, amountPaise: 100_00, spentOn: '2026-12-10' });
    addClaim({ teamId: 2, userId: members.outsider.userId, amountPaise: 900_00, spentOn: '2026-12-10' });

    const teamCsv = await (await exportFor(members.admin)).text();
    const outsiderCsv = await (await exportFor(members.outsider)).text();

    assert.match(teamCsv, /"Total",,100\.00/);
    assert.doesNotMatch(teamCsv, /900\.00/);
    assert.match(outsiderCsv, /"Total",,900\.00/);
    assert.doesNotMatch(outsiderCsv, /100\.00/);
  });

  test('person totals exclude expenses assigned to a different team for the same user', async () => {
    addClaim({ userId: members.m3.userId, amountPaise: 100_00, spentOn: '2026-12-10' });
    addClaim({ teamId: 2, userId: members.m3.userId, amountPaise: 900_00, spentOn: '2026-12-10' });

    const csv = await (await exportFor(members.admin)).text();

    assert.match(csv, /"Total",,100\.00/);
    assert.match(csv, /"Member Three",1,100\.00/);
    assert.doesNotMatch(csv, /900\.00/);
  });

  test('invalid month values return 400 instead of producing a download', async () => {
    const invalidMonths = ['2026-00', '2026-13', '2026-2', 'not-a-month', '2026-12-extra'];

    for (const month of invalidMonths) {
      const response = await exportFor(members.admin, month);
      assert.equal(response.status, 400, month);
    }
  });

  test('an omitted month defaults to the server TEAM_TIMEZONE month', async () => {
    const handler = createReportExportHandler(async () => members.admin);
    const response = await handler(new NextRequest('http://localhost/api/reports/export'), { params: Promise.resolve({}) });

    assert.equal(TEAM_TZ, 'America/Los_Angeles');
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="ledgerly-report-${currentMonth()}.csv"`);
  });

  test('filters selected month by spent_on and counts approved and reimbursed only', async () => {
    addClaim({ category: 'Travel', amountPaise: 100_01, spentOn: '2026-12-02', createdAt: '2027-01-02T00:00:00.000Z', status: 'approved' });
    addClaim({ category: 'Travel', amountPaise: 200_02, spentOn: '2026-12-30', createdAt: '2026-11-30T18:30:00.000Z', status: 'reimbursed' });
    addClaim({ category: 'Food', amountPaise: 999_00, spentOn: '2026-12-15', status: 'submitted' });
    addClaim({ category: 'Office', amountPaise: 888_00, spentOn: '2026-12-16', status: 'rejected' });
    addClaim({ category: 'Travel', amountPaise: 777_00, spentOn: '2027-01-01', status: 'approved' });

    const csv = await (await exportFor(members.admin)).text();
    const reportTotal = monthlySummary(members.admin, '2026-12').totalPaise;

    assert.match(csv, /"Travel",2,300\.03/);
    assert.doesNotMatch(csv, /"Food"|"Office"|777\.00/);
    assert.equal(reportTotal, 30_003);
    assert.ok(csv.includes(`"Total",,${csvRupees(reportTotal)}`));
  });

  test('empty month emits zero totals while keeping the team person section', async () => {
    const csv = await (await exportFor(members.owner, '2027-02')).text();

    assert.match(csv, /Spend by category/);
    assert.match(csv, /Spend by person/);
    assert.match(csv, /"Total",,0\.00/);
    assert.match(csv, /"Member Three",0,0\.00/);
    assert.doesNotMatch(csv, /"Food",/);
  });

  test('handles December-to-January and leap/non-leap February month selection', async () => {
    addClaim({ amountPaise: 100, spentOn: '2026-12-31' });
    addClaim({ amountPaise: 200, spentOn: '2027-01-01' });
    addClaim({ amountPaise: 300, spentOn: '2027-02-28' });
    addClaim({ amountPaise: 400, spentOn: '2028-02-29' });

    const december = await (await exportFor(members.m3, '2026-12')).text();
    const january = await (await exportFor(members.m3, '2027-01')).text();
    const nonLeapFebruary = await (await exportFor(members.m3, '2027-02')).text();
    const leapFebruary = await (await exportFor(members.m3, '2028-02')).text();

    assert.match(december, /"Total",,1\.00/);
    assert.match(january, /"Total",,2\.00/);
    assert.match(nonLeapFebruary, /"Total",,3\.00/);
    assert.match(leapFebruary, /"Total",,4\.00/);
  });

  test('uses calendar spend dates across UTC and TEAM_TIMEZONE timestamp boundaries', async () => {
    addClaim({ amountPaise: 100, spentOn: '2026-11-30', createdAt: '2026-12-01T00:00:00.000Z' });
    addClaim({ amountPaise: 200, spentOn: '2026-12-01', createdAt: '2026-11-30T18:30:00.000Z' });
    addClaim({ amountPaise: 300, spentOn: '2026-12-31', createdAt: '2027-01-01T00:00:00.000Z' });
    addClaim({ amountPaise: 400, spentOn: '2027-01-01', createdAt: '2026-12-31T18:30:00.000Z' });

    const csv = await (await exportFor(members.m3, '2026-12')).text();

    assert.match(csv, /"Total",,5\.00/);
  });

  test('quotes commas, double quotes, newlines and Unicode in user text', () => {
    const value = 'Café 東京, "Team"\r\nSecond line';

    assert.equal(csvTextCell(value), '"Café 東京, ""Team""\r\nSecond line"');
  });

  test('preserves special names as a single quoted person field in the exported CSV', async () => {
    const name = 'Café 東京, "Team"\r\nSecond line';
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, members.m3.userId);
    addClaim({ userId: members.m3.userId, amountPaise: 100, spentOn: '2026-12-10' });

    const csv = await (await exportFor(members.admin)).text();

    assert.ok(csv.includes(`${csvTextCell(name)},1,1.00`));
  });

  test('protects formula triggers even after whitespace and control characters', async () => {
    const payloads = [
      '=1+1', '+SUM(A1:A2)', '-1+2', '@SUM(A1)',
      '  =1+1', '\t=1+1', '\u0000\t@SUM(A1)', '\r\n+cmd', '\uFEFF=1+1', '\u200B=1+1',
    ];

    for (const payload of payloads) {
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run(payload, members.m3.userId);
      const csv = monthlyReportCsv(members.admin, '2026-12');
      assert.ok(csv.includes(csvTextCell(`'${payload}`)), JSON.stringify(payload));
    }
    assert.equal(csvTextCell('Plain text'), '"Plain text"');
  });

  test('download response has CSV and attachment headers', async () => {
    const response = await exportFor(members.admin);

    assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(response.headers.get('content-disposition'), 'attachment; filename="ledgerly-report-2026-12.csv"');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  });

  test('formats rupees as exact plain numeric values with two decimals', () => {
    assert.equal(csvRupees(0), '0.00');
    assert.equal(csvRupees(1), '0.01');
    assert.equal(csvRupees(123_45), '123.45');
    assert.equal(csvRupees(1_234_567), '12345.67');
    assert.equal(csvRupees(-1), '-0.01');
  });
});
