import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const expenses = await import('../src/lib/expenses/service');
const payments = await import('../src/lib/payments/service');
const { scorePayment } = await import('../src/lib/payments/priority');
const { db } = await import('./helpers');
const { HttpError } = await import('../src/lib/core/errors');

before(seedTeam);

async function assertStatus(fn: () => unknown, status: number) {
  await assert.rejects(
    async () => fn(),
    (err: unknown) => err instanceof HttpError && err.status === status,
  );
}

async function submittedClaim(amount: number, merchant: string) {
  const claim = await expenses.createExpense(members.m3, {
    amount,
    currency: 'INR',
    category: 'Travel',
    merchant,
    spentOn: daysAgo(2),
  });
  await expenses.submitExpense(members.m3, claim.id);
  return claim;
}

describe('payment priority and follow-ups', () => {
  test('priority scoring uses overdue days, age, amount and follow-ups', () => {
    const low = scorePayment({ ageDays: 2, overdueDays: 0, amountPaise: 900_00, followUpCount: 0 });
    const medium = scorePayment({ ageDays: 8, overdueDays: 1, amountPaise: 2_000_00, followUpCount: 0 });
    const high = scorePayment({ ageDays: 16, overdueDays: 9, amountPaise: 18_000_00, followUpCount: 2 });
    assert.equal(low.level, 'low');
    assert.equal(medium.level, 'medium');
    assert.equal(high.level, 'high');
    assert.ok(high.score > medium.score && medium.score > low.score);
  });

  test('admin queue ranks pending payments and hides another team', async () => {
    const older = await submittedClaim(12_000, 'IndiGo');
    db.prepare(`UPDATE expenses SET submitted_at = ? WHERE id = ?`).run(`${daysAgo(16)}T05:00:00.000Z`, older.id);
    const listed = payments.listPayments(members.admin);
    const row = listed.items.find((item) => item.expenseId === older.id);
    assert.ok(row);
    assert.equal(row?.level, 'high');
    assert.equal(payments.listPayments(members.outsider).items.some((item) => item.expenseId === older.id), false);

    const mine = payments.listPayments(members.m3);
    assert.ok(mine.items.every((item) => item.userId === members.m3.userId));
    assert.equal(payments.listPayments(members.m4).items.some((item) => item.expenseId === older.id), false);
  });

  test('follow-up is blocked before 7 days and allowed afterwards', async () => {
    const claim = await submittedClaim(1500, 'Uber');
    await assertStatus(() => payments.raiseFollowUp(members.m3, claim.id, { message: 'Any update?' }), 422);

    db.prepare(`UPDATE expenses SET submitted_at = ? WHERE id = ?`).run(`${daysAgo(8)}T05:00:00.000Z`, claim.id);
    const raised = await payments.raiseFollowUp(members.m3, claim.id, { message: 'Please share an update on this reimbursement.' });
    assert.equal(raised.followUps.length, 1);
    assert.ok(raised.history.some((item) => item.kind === 'followup'));

    await assertStatus(() => payments.raiseFollowUp(members.m3, claim.id, { message: 'Following up again today.' }), 422);
    await assertStatus(() => payments.raiseFollowUp(members.m4, claim.id, { message: 'Not my claim.' }), 404);
  });

  test('admin can respond and later status changes recalculate priority', async () => {
    const claim = await submittedClaim(18_450, 'Taj Lands End');
    db.prepare(`UPDATE expenses SET submitted_at = ? WHERE id = ?`).run(`${daysAgo(10)}T05:00:00.000Z`, claim.id);
    const raised = await payments.raiseFollowUp(members.m3, claim.id, { message: 'This payment is still waiting.' });
    const followUpId = raised.followUps[0].id;

    await assertStatus(() => payments.respondToFollowUp(members.m3, followUpId, { body: 'I cannot respond to myself.' }), 403);
    const responded = await payments.respondToFollowUp(members.admin, followUpId, { body: 'Approval is queued for tomorrow.' });
    assert.equal(responded.followUps[0].response?.body, 'Approval is queued for tomorrow.');
    assert.ok(responded.history.some((item) => item.kind === 'response'));

    await expenses.approveExpense(members.admin, claim.id);
    const afterApprove = payments.getPaymentDetail(members.admin, claim.id);
    assert.ok(afterApprove.history.some((item) => item.kind === 'status_change' && /approved/.test(item.note)));
    assert.equal(afterApprove.payment?.status, 'approved');

    await expenses.reimburseExpense(members.admin, claim.id);
    const afterPay = payments.getPaymentDetail(members.m3, claim.id);
    assert.equal(afterPay.payment, null);
    assert.ok(afterPay.history.some((item) => item.kind === 'priority_update' && /cleared/.test(item.note)));
  });
});
