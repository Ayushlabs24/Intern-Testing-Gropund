import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, db, members, seedTeam } from './helpers';

const svc = await import('../src/lib/expenses/service');
const { getBalance } = await import('../src/lib/wallet/service');
const { HttpError } = await import('../src/lib/core/errors');

before(seedTeam);

const claim = (overrides: Record<string, unknown> = {}) => ({
  amount: 18450,
  currency: 'INR',
  category: 'Travel',
  merchant: 'Indigo',
  spentOn: daysAgo(2),
  ...overrides,
});

async function assertStatus(fn: () => unknown, status: number) {
  await assert.rejects(
    async () => fn(),
    (err: unknown) => err instanceof HttpError && err.status === status,
  );
}

function reimbursementEntries(expenseId: number) {
  return db
    .prepare(
      `SELECT * FROM ledger_entries WHERE kind = 'reimbursement' AND ref_type = 'expense' AND ref_id = ? ORDER BY id`,
    )
    .all(expenseId) as { amount_paise: number; balance_after: number; user_id: number }[];
}

describe('A-2: reimbursement amount integrity', () => {
  test('reimburses exactly the approved amount and updates wallet + ledger', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await svc.approveExpense(members.admin, e.id, 'ok');

    const before = getBalance(members.m4.userId);
    const paid = await svc.reimburseExpense(members.admin, e.id);

    assert.equal(paid.status, 'reimbursed');
    assert.equal(paid.amount_paise, 18_450_00);
    assert.equal(getBalance(members.m4.userId), before + 18_450_00);

    const entries = reimbursementEntries(e.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].amount_paise, 18_450_00);
    assert.equal(entries[0].balance_after, getBalance(members.m4.userId));
  });

  test('claimant cannot raise the amount after approval (blocks the ₹18,450 → ₹28,450 attack)', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await svc.approveExpense(members.admin, e.id);

    await assert.rejects(svc.updateExpense(members.m4, e.id, { amount: 28450 }), /no longer be edited/);

    const before = getBalance(members.m4.userId);
    const paid = await svc.reimburseExpense(members.admin, e.id);
    assert.equal(paid.amount_paise, 18_450_00);
    assert.equal(getBalance(members.m4.userId), before + 18_450_00);
    assert.equal(reimbursementEntries(e.id)[0].amount_paise, 18_450_00);
  });

  test('claimant cannot edit a submitted claim either', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await assert.rejects(svc.updateExpense(members.m4, e.id, { amount: 28450 }), /no longer be edited/);
    assert.equal(svc.getExpenseDetail(members.m4, e.id).expense.amount_paise, 18_450_00);
  });

  test('rejected claims can still be corrected and resubmitted', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await svc.rejectExpense(members.admin, e.id, 'Wrong category');
    const updated = await svc.updateExpense(members.m4, e.id, { category: 'Office', amount: 5000 });
    assert.equal(updated.category, 'Office');
    assert.equal(updated.amount_paise, 5_000_00);
    assert.equal((await svc.submitExpense(members.m4, e.id)).status, 'submitted');
  });

  test('duplicate reimbursement is rejected and does not credit the wallet twice', async () => {
    const e = await svc.createExpense(members.m4, claim({ amount: 1000, submit: true }));
    await svc.approveExpense(members.admin, e.id);
    await svc.reimburseExpense(members.admin, e.id);

    const afterFirst = getBalance(members.m4.userId);
    await assertStatus(() => svc.reimburseExpense(members.admin, e.id), 409);
    assert.equal(getBalance(members.m4.userId), afterFirst);
    assert.equal(reimbursementEntries(e.id).length, 1);
  });

  test('unauthorized users cannot reimburse', async () => {
    const e = await svc.createExpense(members.m4, claim({ amount: 500, submit: true }));
    await svc.approveExpense(members.admin, e.id);

    await assertStatus(() => svc.reimburseExpense(members.m3, e.id), 403);
    await assertStatus(() => svc.reimburseExpense(members.outsider, e.id), 404);
    assert.equal(svc.getExpenseDetail(members.admin, e.id).expense.status, 'approved');
    assert.equal(reimbursementEntries(e.id).length, 0);
  });

  test('a failed reimbursement leaves no partial wallet or status change', async () => {
    const draft = await svc.createExpense(members.m4, claim({ amount: 750 }));
    const before = getBalance(members.m4.userId);

    await assertStatus(() => svc.reimburseExpense(members.admin, draft.id), 409);

    assert.equal(getBalance(members.m4.userId), before);
    assert.equal(svc.getExpenseDetail(members.m4, draft.id).expense.status, 'draft');
    assert.equal(reimbursementEntries(draft.id).length, 0);
  });

  test('reimburse API never takes a client-supplied amount (server uses the stored claim)', async () => {
    // Route signature has no amount body; service signature has no amount arg.
    // Guard this contract so a future change cannot reintroduce the attack.
    assert.equal(svc.reimburseExpense.length, 2);
  });
});
