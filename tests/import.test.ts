import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';

const { importExpensesCsv } = await import('../src/lib/expenses/import');

before(seedTeam);

const header = 'date,employee_email,merchant,amount,category';

describe('CSV import', () => {
  test('imports rows as submitted claims for each employee', () => {
    const csv = [header, '2026-12-05,member3@test.co,Uber,450,Travel', '2026-12-06,member4@test.co,Swiggy,320.50,Food'].join('\n');
    const res = importExpensesCsv(members.admin, csv);
    assert.equal(res.imported, 2);
    const rows = db.prepare("SELECT user_id, status, amount_paise FROM expenses WHERE source = 'import' ORDER BY id").all() as {
      user_id: number;
      status: string;
      amount_paise: number;
    }[];
    assert.deepEqual(rows.map((r) => r.user_id), [3, 4]);
    assert.ok(rows.every((r) => r.status === 'submitted'));
    assert.equal(rows[1].amount_paise, 32050);
  });

  test('skips unknown employees and categories', () => {
    const csv = [header, '2026-12-05,nobody@test.co,Uber,450,Travel', '2026-12-05,member3@test.co,Uber,450,Snacks'].join('\n');
    const res = importExpensesCsv(members.admin, csv);
    assert.equal(res.imported, 0);
    assert.equal(res.skipped.length, 2);
  });

  test('requires the expected columns', () => {
    assert.throws(() => importExpensesCsv(members.admin, 'date,amount\n2026-12-01,5'), /Missing columns/);
  });

  test('members cannot import', () => {
    assert.throws(() => importExpensesCsv(members.m3, `${header}\n2026-12-05,member3@test.co,Uber,450,Travel`), /not allowed/);
  });
});
