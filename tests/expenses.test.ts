import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const svc = await import('../src/lib/expenses/service');
const { canTransition } = await import('../src/lib/expenses/workflow');
const { submissionProblems } = await import('../src/lib/expenses/policy');
const { getBalance } = await import('../src/lib/wallet/service');

before(seedTeam);

const claim = (overrides: Record<string, unknown> = {}) => ({
  amount: 1200,
  currency: 'INR',
  category: 'Food',
  merchant: 'Cafe',
  spentOn: daysAgo(2),
  ...overrides,
});

describe('workflow', () => {
  test('follows the documented lifecycle', () => {
    assert.ok(canTransition('draft', 'submitted'));
    assert.ok(canTransition('approved', 'reimbursed'));
    assert.ok(!canTransition('draft', 'approved'));
    assert.ok(!canTransition('reimbursed', 'rejected'));
  });
});

describe('policy', () => {
  test('flags claims over the category limit', () => {
    const problems = submissionProblems({ amount_paise: 6_000_00, category: 'Food', spent_on: daysAgo(1), merchant: 'X' });
    assert.equal(problems.length, 1);
  });
  test('flags future and stale dates', () => {
    assert.equal(submissionProblems({ amount_paise: 100, category: 'Food', spent_on: daysAgo(-3), merchant: 'X' }).length, 1);
    assert.equal(submissionProblems({ amount_paise: 100, category: 'Food', spent_on: daysAgo(120), merchant: 'X' }).length, 1);
  });
});

describe('claim lifecycle', () => {
  test('create → submit → approve → reimburse credits the wallet', async () => {
    const created = await svc.createExpense(members.m4, claim({ submit: true }));
    assert.equal(created.status, 'submitted');

    const approved = await svc.approveExpense(members.admin, created.id, 'ok');
    assert.equal(approved.status, 'approved');
    assert.equal(approved.decided_by, members.admin.userId);

    const before = getBalance(members.m4.userId);
    const paid = await svc.reimburseExpense(members.admin, created.id);
    assert.equal(paid.status, 'reimbursed');
    assert.equal(getBalance(members.m4.userId), before + 120000);
  });

  test('converts foreign currency at the current rate', async () => {
    const e = await svc.createExpense(members.m3, claim({ amount: 10, currency: 'USD', category: 'Software' }));
    assert.equal(e.amount_paise, 84120);
    assert.equal(e.fx_rate, 84.12);
  });

  test('nobody approves their own claim', async () => {
    const e = await svc.createExpense(members.admin, claim({ submit: true }));
    await assert.rejects(svc.approveExpense(members.admin, e.id), /own claim/);
  });

  test('members cannot approve', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await assert.rejects(svc.approveExpense(members.m3, e.id), /not allowed/);
  });

  test('rejecting needs a reason', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await assert.rejects(svc.rejectExpense(members.admin, e.id, '  '), /why/);
  });

  test('reimbursed claims are locked', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await svc.approveExpense(members.admin, e.id);
    await svc.reimburseExpense(members.admin, e.id);
    await assert.rejects(svc.updateExpense(members.m4, e.id, { amount: 1 }), /no longer be edited/);
  });

  test('only drafts can be deleted', async () => {
    const draft = await svc.createExpense(members.m3, claim());
    svc.deleteExpense(members.m3, draft.id);
    const submitted = await svc.createExpense(members.m3, claim({ submit: true }));
    assert.throws(() => svc.deleteExpense(members.m3, submitted.id), /Only drafts/);
  });
});

describe('listing', () => {
  test('members only see their own claims', () => {
    const page = svc.listExpenses(members.m3, {});
    assert.ok(page.items.length > 0);
    assert.ok(page.items.every((e) => e.user_id === members.m3.userId));
  });

  test('filters by status', () => {
    const page = svc.listExpenses(members.admin, { status: 'reimbursed' });
    assert.ok(page.items.length >= 2);
    assert.ok(page.items.every((e) => e.status === 'reimbursed'));
  });

  test('filters by category', () => {
    const page = svc.listExpenses(members.admin, { category: 'Software' });
    assert.ok(page.items.every((e) => e.category === 'Software'));
  });

  test('outsiders see nothing from another team', () => {
    const page = svc.listExpenses(members.outsider, {});
    assert.equal(page.total, 0);
  });
});
