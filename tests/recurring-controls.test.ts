import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';
const { applySchema } = await import('../src/lib/db');

process.env.TEAM_TIMEZONE = 'Asia/Kolkata';

const { runDueRecurring, createRecurring, setEndDate, setPauseUntil, setSkipNextRun, listRecurring } = await import('../src/lib/recurring/service');
const { nextEligibleRunDates } = await import('../src/lib/recurring/schedule');

before(seedTeam);
beforeEach(() => db.exec('DELETE FROM expense_events; DELETE FROM expenses; DELETE FROM recurring_expenses; DELETE FROM audit_log'));

const insertRecurring = db.prepare(`
  INSERT INTO recurring_expenses (team_id, user_id, amount, currency, category, merchant, description, start_on, next_run_on, end_on)
  VALUES (1, 3, 100, 'INR', 'Software', 'Control test', '', @start, @next, @end)
`);
function add(start: string, end: string | null = null, next = start) {
  return Number(insertRecurring.run({ start, next, end }).lastInsertRowid);
}
const dates = db.prepare('SELECT spent_on FROM expenses WHERE recurring_id = ? ORDER BY spent_on');
const row = db.prepare('SELECT next_run_on, end_on, pause_until, skip_next_run, active FROM recurring_expenses WHERE id = ?');

describe('recurring expense controls', () => {
  test('end date is optional and inclusive; no later occurrence is created', async () => {
    const id = add('2027-01-31', '2027-02-28');
    await runDueRecurring('2027-03-31');
    assert.deepEqual((dates.all(id) as { spent_on: string }[]).map((x) => x.spent_on), ['2027-01-31', '2027-02-28']);
    assert.equal((row.get(id) as { active: number }).active, 0);
  });

  test('end dates can be changed or removed and invalid ranges are rejected', () => {
    const id = add('2027-01-15');
    setEndDate(members.m3, id, '2027-02-15');
    assert.equal((row.get(id) as { end_on: string }).end_on, '2027-02-15');
    setEndDate(members.m3, id, null);
    assert.equal((row.get(id) as { end_on: string | null }).end_on, null);
    assert.throws(() => setEndDate(members.m3, id, '2027-01-14'));
    assert.throws(() => setEndDate(members.m3, id, '2027-02-30'));
  });

  test('create validates end date and accepts an omitted date', () => {
    const id = createRecurring(members.m3, { amount: 10, currency: 'INR', category: 'Software', merchant: 'New', startOn: '2027-01-31' });
    assert.equal((row.get(id) as { end_on: string | null }).end_on, null);
    assert.throws(() => createRecurring(members.m3, { amount: 10, currency: 'INR', category: 'Software', merchant: 'Bad', startOn: '2027-02-01', endOn: '2027-01-31' }));
  });

  test('skip consumes one run, resumes the original day, and repeated requests remain one skip', async () => {
    const id = add('2027-01-31');
    setSkipNextRun(members.m3, id, true);
    setSkipNextRun(members.m3, id, true);
    await runDueRecurring('2027-03-31');
    assert.deepEqual((dates.all(id) as { spent_on: string }[]).map((x) => x.spent_on), ['2027-02-28', '2027-03-31']);
    assert.equal((row.get(id) as { next_run_on: string; skip_next_run: number }).next_run_on, '2027-04-30');
    assert.equal((row.get(id) as { skip_next_run: number }).skip_next_run, 0);
  });

  test('pause skips missed occurrences without catch-up; pause date itself is eligible when scheduled', async () => {
    const id = add('2027-01-15');
    setPauseUntil(members.m3, id, '2027-03-15');
    await runDueRecurring('2027-04-15');
    assert.deepEqual((dates.all(id) as { spent_on: string }[]).map((x) => x.spent_on), ['2027-03-15', '2027-04-15']);
  });

  test('a pending skip survives pause and applies to the first eligible run', async () => {
    const id = add('2027-01-31');
    setSkipNextRun(members.m3, id, true);
    setPauseUntil(members.m3, id, '2027-03-01');
    await runDueRecurring('2027-04-30');
    assert.deepEqual((dates.all(id) as { spent_on: string }[]).map((x) => x.spent_on), ['2027-04-30']);
    assert.equal((row.get(id) as { skip_next_run: number }).skip_next_run, 0);
  });

  test('skip on the final allowed date ends cleanly and clears its pending state', async () => {
    const id = add('2027-01-15', '2027-01-15');
    setSkipNextRun(members.m3, id, true);
    await runDueRecurring('2027-01-15');
    assert.deepEqual(dates.all(id), []);
    assert.deepEqual(row.get(id), { next_run_on: '2027-02-15', end_on: '2027-01-15', pause_until: null, skip_next_run: 0, active: 0 });
  });

  test('pause beyond the end date creates nothing and clears a pending skip', async () => {
    const id = add('2027-01-15', '2027-02-15');
    setSkipNextRun(members.m3, id, true);
    setPauseUntil(members.m3, id, '2027-03-01');
    await runDueRecurring('2027-01-15');
    assert.deepEqual(dates.all(id), []);
    assert.deepEqual(row.get(id), { next_run_on: '2027-03-15', end_on: '2027-02-15', pause_until: '2027-03-01', skip_next_run: 0, active: 0 });
  });

  test('invalid past pause dates and cross-team ownership are rejected', () => {
    const id = add('2027-01-15');
    assert.throws(() => setPauseUntil(members.m3, id, '2020-01-01'));
    assert.throws(() => setEndDate(members.m4, id, null));
    assert.throws(() => setEndDate(members.outsider, id, null));
  });

  test('list is scoped to the member current team', () => {
    add('2027-01-15');
    assert.equal(listRecurring({ ...members.m3, teamId: 2 }).length, 0);
  });

  test('running overlapping jobs creates one claim for an occurrence', async () => {
    const id = add('2027-01-15');
    await Promise.all([runDueRecurring('2027-01-15'), runDueRecurring('2027-01-15')]);
    assert.deepEqual((dates.all(id) as { spent_on: string }[]).map((x) => x.spent_on), ['2027-01-15']);
  });

  test('multiple series can each create a same-date claim, while preview is read-only', async () => {
    const one = add('2027-01-15');
    const two = add('2027-01-15');
    const beforeState = db.prepare('SELECT id, next_run_on FROM recurring_expenses ORDER BY id').all();
    const listed = listRecurring(members.m3);
    assert.deepEqual(nextEligibleRunDates(listed[0], 6), ['2027-01-15', '2027-02-15', '2027-03-15', '2027-04-15', '2027-05-15', '2027-06-15']);
    assert.deepEqual(db.prepare('SELECT id, next_run_on FROM recurring_expenses ORDER BY id').all(), beforeState);
    await runDueRecurring('2027-01-15');
    assert.equal((dates.all(one) as unknown[]).length, 1);
    assert.equal((dates.all(two) as unknown[]).length, 1);
  });

  test('preview eligible dates match scheduler results across pause, skip and end controls', async () => {
    const id = add('2027-01-31', '2027-05-31');
    setSkipNextRun(members.m3, id, true);
    setPauseUntil(members.m3, id, '2027-03-01');
    const preview = listRecurring(members.m3)[0].nextRunDates;

    const actual: string[] = [];
    for (const today of ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']) {
      actual.push(...(await runDueRecurring(today)).created.map((claim) => claim.spentOn));
    }
    assert.deepEqual(preview, actual);
    assert.deepEqual(actual, ['2027-04-30', '2027-05-31']);
  });

  test('failed cursor advancement rolls back the new claim and allows a safe retry', async () => {
    const id = add('2027-01-15');
    db.exec(`CREATE TRIGGER fail_recurring_advance BEFORE UPDATE OF next_run_on ON recurring_expenses BEGIN SELECT RAISE(ABORT, 'forced failure'); END`);
    const failed = await runDueRecurring('2027-01-15');
    assert.equal(failed.failed.length, 1);
    assert.equal((dates.all(id) as unknown[]).length, 0);
    db.exec('DROP TRIGGER fail_recurring_advance');
    await runDueRecurring('2027-01-15');
    assert.equal((dates.all(id) as unknown[]).length, 1);
  });

  test('audit failure rolls back the claim and cursor together', async () => {
    const id = add('2027-01-15');
    db.exec(`CREATE TRIGGER fail_recurring_audit BEFORE INSERT ON audit_log WHEN NEW.action = 'expense.create' BEGIN SELECT RAISE(ABORT, 'forced audit failure'); END`);
    const result = await runDueRecurring('2027-01-15');
    assert.equal(result.failed.length, 1);
    assert.equal((dates.all(id) as unknown[]).length, 0);
    assert.equal((row.get(id) as { next_run_on: string }).next_run_on, '2027-01-15');
    db.exec('DROP TRIGGER fail_recurring_audit');
    await runDueRecurring('2027-01-15');
    assert.equal((dates.all(id) as unknown[]).length, 1);
  });

  test('migration adds controls to a legacy schema without deleting existing recurring claims', async () => {
    const id = add('2027-01-15', null, '2027-02-15');
    db.prepare(`INSERT INTO expenses (team_id, user_id, amount_paise, original_amount, category, merchant, description, spent_on, status, source, recurring_id, created_at, updated_at)
      VALUES (1, 3, 10000, 100, 'Software', 'Control test', '', '2027-01-15', 'draft', 'recurring', ?, 'now', 'now')`).run(id);
    db.exec(`DROP INDEX IF EXISTS idx_expenses_recurring_occurrence;
      ALTER TABLE expenses DROP COLUMN recurring_occurrence_key;
      ALTER TABLE recurring_expenses DROP COLUMN end_on;
      ALTER TABLE recurring_expenses DROP COLUMN pause_until;
      ALTER TABLE recurring_expenses DROP COLUMN skip_next_run;`);

    applySchema(db);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM expenses WHERE recurring_id = ?').get(id) as { n: number }).n, 1);
    await runDueRecurring('2027-02-15');
    assert.deepEqual((dates.all(id) as { spent_on: string }[]).map((x) => x.spent_on), ['2027-01-15', '2027-02-15']);
  });
});
