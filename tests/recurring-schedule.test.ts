import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';

process.env.TEAM_TIMEZONE = 'Asia/Kolkata';

const { nextMonthlyRun, nextEligibleRunDates, runsBetween } = await import('../src/lib/recurring/schedule');
const { todayIn } = await import('../src/lib/core/time');
const { runDueRecurring } = await import('../src/lib/recurring/service');

before(seedTeam);
beforeEach(() => db.exec('DELETE FROM expense_events; DELETE FROM expenses; DELETE FROM recurring_expenses; DELETE FROM audit_log'));

const insertRecurring = db.prepare(`
  INSERT INTO recurring_expenses (
    team_id, user_id, amount, currency, category, merchant, description, start_on, next_run_on
  ) VALUES (@teamId, @userId, 100, 'INR', 'Software', 'Test subscription', '', @startOn, @nextRunOn)
`);

function addRecurring(startOn: string, nextRunOn = startOn): number {
  return Number(insertRecurring.run({ teamId: members.m3.teamId, userId: members.m3.userId, startOn, nextRunOn }).lastInsertRowid);
}

const expenseDates = db.prepare('SELECT spent_on, status, source, recurring_id FROM expenses WHERE recurring_id = ? ORDER BY spent_on');
const nextRunDate = db.prepare('SELECT next_run_on FROM recurring_expenses WHERE id = ?');

describe('monthly recurring schedule dates', () => {
  test('January 31 clamps to February 28 in a non-leap year', () => {
    assert.deepEqual(runsBetween('2027-01-31', '2027-02-28'), ['2027-01-31', '2027-02-28']);
  });

  test('January 31 clamps to February 29 in a leap year', () => {
    assert.deepEqual(runsBetween('2028-01-31', '2028-02-29'), ['2028-01-31', '2028-02-29']);
  });

  test('a February 28 run for a 31st schedule returns to March 31', () => {
    assert.deepEqual(runsBetween('2027-01-31', '2027-03-31'), ['2027-01-31', '2027-02-28', '2027-03-31']);
  });

  test('a February 29 run for a 31st schedule returns to March 31 in a leap year', () => {
    assert.deepEqual(runsBetween('2028-01-31', '2028-03-31'), ['2028-01-31', '2028-02-29', '2028-03-31']);
  });

  test('March 31 clamps to April 30', () => {
    assert.equal(nextMonthlyRun('2027-03-31'), '2027-04-30');
  });

  test('an April 30 run for a 31st schedule returns to May 31', () => {
    assert.deepEqual(runsBetween('2027-01-31', '2027-05-31'), [
      '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31',
    ]);
  });

  test('a subscription scheduled on the 28th stays on the 28th', () => {
    assert.deepEqual(runsBetween('2027-01-28', '2027-03-28'), ['2027-01-28', '2027-02-28', '2027-03-28']);
  });

  test('a subscription scheduled on the 29th returns to the 29th after a short February', () => {
    assert.deepEqual(runsBetween('2027-01-29', '2027-03-29'), ['2027-01-29', '2027-02-28', '2027-03-29']);
  });

  test('a subscription scheduled on the 30th returns to the 30th after a short February', () => {
    assert.deepEqual(runsBetween('2027-01-30', '2027-03-30'), ['2027-01-30', '2027-02-28', '2027-03-30']);
  });

  test('a 29th schedule uses leap day and returns to the 29th', () => {
    assert.deepEqual(runsBetween('2028-01-29', '2028-03-29'), ['2028-01-29', '2028-02-29', '2028-03-29']);
  });

  test('a normal 15th schedule stays on the 15th', () => {
    assert.deepEqual(runsBetween('2027-01-15', '2027-04-15'), [
      '2027-01-15', '2027-02-15', '2027-03-15', '2027-04-15',
    ]);
  });

  test('December 31 advances into January and keeps the original day over the year change', () => {
    assert.deepEqual(runsBetween('2026-12-31', '2027-03-31'), [
      '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31',
    ]);
  });

  test('preview returns six dates and does not mutate its input schedule', () => {
    const schedule = { start_on: '2027-01-31', next_run_on: '2027-01-31', end_on: null, pause_until: null, skip_next_run: 0, active: 1 };
    assert.deepEqual(nextEligibleRunDates(schedule, 6), [
      '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31', '2027-06-30',
    ]);
    assert.equal(schedule.next_run_on, '2027-01-31');
  });

  test('preview excludes one pending skip, pause dates and occurrences after end date', () => {
    const schedule = { start_on: '2027-01-31', next_run_on: '2027-01-31', end_on: '2027-05-31', pause_until: '2027-03-01', skip_next_run: 1, active: 1 };
    assert.deepEqual(nextEligibleRunDates(schedule, 6), ['2027-04-30', '2027-05-31']);
  });

  test('preview shows only future eligible dates after overdue dates and skips', () => {
    const schedule = { start_on: '2027-01-15', next_run_on: '2027-01-15', end_on: null, pause_until: null, skip_next_run: 1, active: 1 };
    assert.deepEqual(nextEligibleRunDates(schedule, 2, '2027-02-01'), ['2027-02-15', '2027-03-15']);
  });
});

describe('recurring claim generation', () => {
  test('catch-up creates one draft claim for every expected monthly date', async () => {
    const recurringId = addRecurring('2027-01-31');

    const result = await runDueRecurring('2027-03-31');
    const claims = expenseDates.all(recurringId) as { spent_on: string; status: string; source: string; recurring_id: number }[];

    assert.deepEqual(result.created.map((claim) => claim.spentOn), ['2027-01-31', '2027-02-28', '2027-03-31']);
    assert.deepEqual(claims.map((claim) => claim.spent_on), ['2027-01-31', '2027-02-28', '2027-03-31']);
    assert.ok(claims.every((claim) => claim.status === 'draft' && claim.source === 'recurring' && claim.recurring_id === recurringId));
    assert.equal((nextRunDate.get(recurringId) as { next_run_on: string }).next_run_on, '2027-04-30');
  });

  test('normalizes a previously overflowed cursor before it creates another claim', async () => {
    const recurringId = addRecurring('2027-01-31', '2027-03-03');

    const beforeScheduledDate = await runDueRecurring('2027-03-03');
    assert.deepEqual(beforeScheduledDate.created, []);
    assert.equal((nextRunDate.get(recurringId) as { next_run_on: string }).next_run_on, '2027-03-31');

    const onScheduledDate = await runDueRecurring('2027-03-31');
    const claims = expenseDates.all(recurringId) as { spent_on: string }[];
    assert.deepEqual(onScheduledDate.created.map((claim) => claim.spentOn), ['2027-03-31']);
    assert.deepEqual(claims.map((claim) => claim.spent_on), ['2027-03-31']);
  });

  test('running the job twice for the same date does not create duplicate claims', async () => {
    const recurringId = addRecurring('2027-01-15');

    const first = await runDueRecurring('2027-01-15');
    const second = await runDueRecurring('2027-01-15');
    const claims = expenseDates.all(recurringId) as { spent_on: string }[];

    assert.deepEqual(first.created.map((claim) => claim.spentOn), ['2027-01-15']);
    assert.deepEqual(second.created, []);
    assert.deepEqual(claims.map((claim) => claim.spent_on), ['2027-01-15']);
  });

  test('uses the team-local calendar date at a UTC date boundary', async () => {
    const recurringId = addRecurring('2027-03-01');
    const justBeforeLocalMidnight = new Date('2027-02-28T18:29:59.000Z');
    const atLocalMidnight = new Date('2027-02-28T18:30:00.000Z');

    assert.equal(todayIn('Asia/Kolkata', justBeforeLocalMidnight), '2027-02-28');
    assert.equal(todayIn('Asia/Kolkata', atLocalMidnight), '2027-03-01');
    assert.deepEqual((await runDueRecurring(todayIn('Asia/Kolkata', justBeforeLocalMidnight))).created, []);
    assert.deepEqual((await runDueRecurring(todayIn('Asia/Kolkata', atLocalMidnight))).created.map((claim) => claim.spentOn), ['2027-03-01']);
    assert.equal((expenseDates.all(recurringId) as { spent_on: string }[]).length, 1);
  });
});
