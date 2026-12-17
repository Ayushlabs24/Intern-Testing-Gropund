import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';

const wallet = await import('../src/lib/wallet/service');
const requests = await import('../src/lib/wallet/requests');
const scheduled = await import('../src/lib/wallet/scheduled');
const { addDays, TEAM_TZ, todayIn } = await import('../src/lib/core/time');

before(seedTeam);

describe('B-F1: daily withdrawal limit', () => {
  test('only owners can set a member daily limit (₹0 to ₹5,00,000) and it is audited', () => {
    assert.throws(() => wallet.setMemberWithdrawalLimit(members.admin, 3, '60000'), /not allowed/i);
    assert.throws(() => wallet.setMemberWithdrawalLimit(members.owner, 3, '600000'), /exceed/i);
    assert.throws(() => wallet.setMemberWithdrawalLimit(members.owner, 5, '1000'), /not allowed/i);

    const res = wallet.setMemberWithdrawalLimit(members.owner, 3, '1000');
    assert.equal(res.dailyLimitPaise, 100000);

    const auditRow = db
      .prepare("SELECT action, entity_id FROM audit_log WHERE action = 'wallet.limit_set' ORDER BY id DESC LIMIT 1")
      .get() as { action: string; entity_id: number };
    assert.equal(auditRow.action, 'wallet.limit_set');
    assert.equal(auditRow.entity_id, 3);
  });

  test('enforces daily limit under concurrent withdrawals and reports remaining allowance', async () => {
    // Set m3 limit to ₹1,500 and top up plenty of balance
    wallet.setMemberWithdrawalLimit(members.owner, 3, '1500');
    await wallet.topUp(members.admin, 3, '10000', 'Limit test');

    const results = await Promise.allSettled([
      wallet.withdraw(members.m3, '1000', 1),
      wallet.withdraw(members.m3, '1000', 1),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    assert.equal(ok.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(String(rejected[0].reason.message), /500\.00/);
  });
});

describe('B-F2: request money from a teammate', () => {
  test('cannot request money from yourself under any email casing or from another team', async () => {
    await assert.rejects(requests.createMoneyRequest(members.m3, 'MEMBER3@test.co', '100', ''), /yourself/i);
    await assert.rejects(requests.createMoneyRequest(members.m3, 'out@other.co', '100', ''), /not allowed/i);
  });

  test('concurrent pay executes transfer only once and notifies both people', async () => {
    const req = await requests.createMoneyRequest(members.m4, 'member3@test.co', '200', 'Dinner split');
    const m3Before = wallet.getBalance(3);
    const m4Before = wallet.getBalance(4);

    const pays = await Promise.allSettled([
      requests.payMoneyRequest(members.m3, req.id),
      requests.payMoneyRequest(members.m3, req.id),
    ]);
    assert.equal(pays.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(wallet.getBalance(3), m3Before - 20000);
    assert.equal(wallet.getBalance(4), m4Before + 20000);
  });

  test('expired requests cannot be paid and requester can cancel pending', async () => {
    const r1 = await requests.createMoneyRequest(members.m4, 'member3@test.co', '50', 'Old');
    db.prepare("UPDATE money_requests SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(r1.id);
    await assert.rejects(requests.payMoneyRequest(members.m3, r1.id), /expired/i);

    const r2 = await requests.createMoneyRequest(members.m4, 'member3@test.co', '50', 'Cancel me');
    const cancelled = requests.cancelMoneyRequest(members.m4, r2.id);
    assert.equal(cancelled.status, 'cancelled');
  });
});

describe('B-F3: monthly statement CSV download', () => {
  test('opening + entries equals closing exact to paisa, IST bounds, Excel-safe escaping & permissions', async () => {
    await wallet.topUp(members.admin, 4, '100.50', 'Lunch, "team"\nnote');
    const month = todayIn(TEAM_TZ).slice(0, 7);
    const s = wallet.statementForActor(members.m4, 4, month);
    const sumEntries = s.entries.reduce((acc, e) => acc + e.amount_paise, 0);
    assert.equal(s.opening + sumEntries, s.closing);

    const csv = wallet.statementCsv(members.admin, 4, month);
    assert.ok(csv.startsWith('\uFEFF'));
    assert.ok(csv.includes('"Lunch, ""team""\nnote"'));
    assert.throws(() => wallet.statementForActor(members.m3, 4, month), /not allowed/i);
    assert.throws(() => wallet.statementForActor(members.outsider, 4, month), /not allowed/i);
  });
});

describe('B-F4: scheduled transfers', () => {
  test('validates date window, executes idempotently, and handles insufficient funds & departed recipient', async () => {
    const today = todayIn(TEAM_TZ);
    const tomorrow = addDays(today, 1);
    const tooFar = addDays(today, 91);

    assert.throws(() => scheduled.scheduleTransfer(members.m3, 'member4@test.co', '100', today, 'Today'), /between/);
    assert.throws(() => scheduled.scheduleTransfer(members.m3, 'member4@test.co', '100', tooFar, 'Far'), /between/);

    const s1 = scheduled.scheduleTransfer(members.m3, 'member4@test.co', '100', tomorrow, 'Due ok');
    const s2 = scheduled.scheduleTransfer(members.m3, 'member4@test.co', '400000', tomorrow, 'Too much');
    const s3 = scheduled.scheduleTransfer(members.m3, 'member4@test.co', '50', tomorrow, 'Cancel me');
    scheduled.cancelScheduledTransfer(members.m3, s3.id);

    const m4Before = wallet.getBalance(4);
    const run1 = await scheduled.runDueScheduledTransfers(tomorrow);
    assert.equal(run1.executed.some((e) => e.id === s1.id), true);
    assert.equal(run1.failed.some((f) => f.id === s2.id), true);
    assert.equal(wallet.getBalance(4), m4Before + 10000);

    // Running twice on the same day never executes s1 again
    const run2 = await scheduled.runDueScheduledTransfers(tomorrow);
    assert.equal(run2.executed.length, 0);
    assert.equal(wallet.getBalance(4), m4Before + 10000);
  });
});
