import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { db, members, seedTeam } from './helpers';

const wallet = await import('../src/lib/wallet/service');
const { parseRupeesToPaise } = await import('../src/lib/wallet/amount');
const budgets = await import('../src/lib/budgets/service');
const { nextMonthlyRun, describeSchedule } = await import('../src/lib/recurring/schedule');

before(seedTeam);

describe('wallet amounts', () => {
  test('accepts numbers and formatted strings', () => {
    assert.equal(parseRupeesToPaise(250), 25000);
    assert.equal(parseRupeesToPaise('1,250.50'), 125050);
    assert.equal(parseRupeesToPaise('₹ 99'), 9900);
  });
  test('rejects junk', () => {
    assert.throws(() => parseRupeesToPaise('abc'));
    assert.throws(() => parseRupeesToPaise(-5));
    assert.throws(() => parseRupeesToPaise('10.555'));
  });
});

describe('wallet', () => {
  test('admins can advance petty cash to teammates', async () => {
    const res = await wallet.topUp(members.admin, members.m4.userId, '500', 'Advance');
    assert.equal(res.balance, 50000);
  });

  test('admins cannot top up another team', async () => {
    await assert.rejects(wallet.topUp(members.admin, members.outsider.userId, '500', ''), /not allowed/);
  });

  test('transfers move money between teammates', async () => {
    const before3 = wallet.getBalance(3);
    const before4 = wallet.getBalance(4);
    await wallet.transfer(members.m3, 'member4@test.co', '100', 'Lunch');
    assert.equal(wallet.getBalance(3), before3 - 10000);
    assert.equal(wallet.getBalance(4), before4 + 10000);
  });

  test('cannot transfer to yourself', async () => {
    await assert.rejects(wallet.transfer(members.m3, 'member3@test.co', '1', ''), /yourself/);
  });

  test('cannot overdraw', async () => {
    await assert.rejects(wallet.withdraw(members.m3, '4999', 1), /Insufficient/);
  });

  test('withdrawals debit the wallet', async () => {
    const before = wallet.getBalance(3);
    await wallet.withdraw(members.m3, '1000', 1);
    assert.equal(wallet.getBalance(3), before - 100000);
  });

  test('ledger balance_after always matches the wallet', () => {
    const last = db.prepare('SELECT balance_after FROM ledger_entries WHERE user_id = 3 ORDER BY id DESC LIMIT 1').get() as {
      balance_after: number;
    };
    assert.equal(last.balance_after, wallet.getBalance(3));
  });
});

describe('budgets', () => {
  test('saving twice updates instead of duplicating', () => {
    const a = budgets.saveBudget(members.admin, { category: 'Travel', amount: 1000 });
    const b = budgets.saveBudget(members.admin, { category: 'Travel', amount: 2000 });
    assert.equal(a, b);
    const list = budgets.listBudgets(members.admin);
    assert.equal(list.filter((x) => x.category === 'Travel' && x.user_id === null).length, 1);
  });

  test('members cannot manage budgets', () => {
    assert.throws(() => budgets.saveBudget(members.m3, { category: 'Food', amount: 100 }), /not allowed/);
  });

  test('state reflects percent used', () => {
    const b = budgets.withSpend(
      { id: 1, team_id: 1, user_id: null, user_name: null, category: 'Office', amount_paise: 1000, created_at: '' },
      '1999-01',
    );
    assert.equal(b.percent, 0);
    assert.equal(b.state, 'ok');
  });
});

describe('recurring schedule', () => {
  test('keeps the day of month', () => {
    assert.equal(nextMonthlyRun('2026-11-15'), '2026-12-15');
    assert.equal(nextMonthlyRun('2026-12-05'), '2027-01-05');
  });
  test('describes the schedule', () => {
    assert.equal(describeSchedule('2026-01-01'), 'Monthly on the 1st');
    assert.equal(describeSchedule('2026-01-22'), 'Monthly on the 22nd');
    assert.equal(describeSchedule('2026-01-13'), 'Monthly on the 13th');
  });
});
