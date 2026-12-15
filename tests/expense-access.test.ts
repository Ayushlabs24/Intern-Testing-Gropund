import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const svc = await import('../src/lib/expenses/service');
const { HttpError } = await import('../src/lib/core/errors');

before(seedTeam);

const claim = (overrides: Record<string, unknown> = {}) => ({
  amount: 1200,
  currency: 'INR',
  category: 'Food',
  merchant: 'Cafe',
  spentOn: daysAgo(2),
  ...overrides,
});

/** Asserts a sync or async call fails with HTTP `status`. */
async function assertStatus(fn: () => unknown, status: number) {
  await assert.rejects(
    async () => fn(),
    (err: unknown) => err instanceof HttpError && err.status === status,
  );
}

const hidden = (fn: () => unknown) => assertStatus(fn, 404);

describe('expense access: viewing (detail page + GET /api/expenses/:id)', () => {
  test('a member can open their own claim', async () => {
    const e = await svc.createExpense(members.m3, claim());
    const detail = svc.getExpenseDetail(members.m3, e.id);
    assert.equal(detail.expense.id, e.id);
  });

  test('a member cannot open a teammate’s claim (404)', async () => {
    const e = await svc.createExpense(members.m3, claim());
    await hidden(() => svc.getExpenseDetail(members.m4, e.id));
  });

  test('a member cannot open another team’s claim (404)', async () => {
    const e = await svc.createExpense(members.outsider, claim());
    await hidden(() => svc.getExpenseDetail(members.m3, e.id));
  });

  test('an admin can open a member’s claim in their team, including its history', async () => {
    const e = await svc.createExpense(members.m3, claim());
    const detail = svc.getExpenseDetail(members.admin, e.id);
    assert.equal(detail.expense.id, e.id);
    assert.ok(detail.events.length >= 1);
  });

  test('an owner can open a member’s claim in their team', async () => {
    const e = await svc.createExpense(members.m3, claim());
    assert.equal(svc.getExpenseDetail(members.owner, e.id).expense.id, e.id);
  });

  test('an admin cannot open another team’s claim (404)', async () => {
    const e = await svc.createExpense(members.outsider, claim());
    await hidden(() => svc.getExpenseDetail(members.admin, e.id));
  });

  test('an owner of another team cannot open this team’s claim (404)', async () => {
    const e = await svc.createExpense(members.m3, claim());
    await hidden(() => svc.getExpenseDetail(members.outsider, e.id));
  });

  test('a missing claim is indistinguishable from a hidden one (404)', async () => {
    await hidden(() => svc.getExpenseDetail(members.m3, 999_999));
  });
});

describe('expense access: modifying (PATCH / DELETE / submit)', () => {
  test('a member can edit, submit and delete their own claims', async () => {
    const e = await svc.createExpense(members.m3, claim());
    const updated = await svc.updateExpense(members.m3, e.id, { merchant: 'Renamed' });
    assert.equal(updated.merchant, 'Renamed');
    assert.equal((await svc.submitExpense(members.m3, e.id)).status, 'submitted');

    const draft = await svc.createExpense(members.m3, claim());
    svc.deleteExpense(members.m3, draft.id);
    await hidden(() => svc.getExpenseDetail(members.m3, draft.id));
  });

  test('a teammate cannot edit, submit or delete a member’s claim (404) and nothing changes', async () => {
    const e = await svc.createExpense(members.m3, claim());
    await hidden(() => svc.updateExpense(members.m4, e.id, { merchant: 'Hacked' }));
    await hidden(() => svc.submitExpense(members.m4, e.id));
    await hidden(() => svc.deleteExpense(members.m4, e.id));

    const after = svc.getExpenseDetail(members.m3, e.id).expense;
    assert.equal(after.merchant, 'Cafe');
    assert.equal(after.status, 'draft');
  });

  test('another team’s admin/owner cannot edit, submit or delete this team’s claim (404)', async () => {
    const e = await svc.createExpense(members.m3, claim());
    await hidden(() => svc.updateExpense(members.outsider, e.id, { merchant: 'Hacked' }));
    await hidden(() => svc.submitExpense(members.outsider, e.id));
    await hidden(() => svc.deleteExpense(members.outsider, e.id));
    assert.equal(svc.getExpenseDetail(members.m3, e.id).expense.merchant, 'Cafe');
  });

  test('existing rule is unchanged: a same-team admin can see a claim but not edit it (403)', async () => {
    const e = await svc.createExpense(members.m3, claim());
    await assertStatus(() => svc.updateExpense(members.admin, e.id, { merchant: 'X' }), 403);
  });
});

describe('expense access: approve / reject / reimburse', () => {
  test('a same-team admin can approve and reimburse; an owner can approve', async () => {
    const a = await svc.createExpense(members.m3, claim({ submit: true }));
    assert.equal((await svc.approveExpense(members.admin, a.id)).status, 'approved');
    assert.equal((await svc.reimburseExpense(members.admin, a.id)).status, 'reimbursed');

    const b = await svc.createExpense(members.m4, claim({ submit: true }));
    assert.equal((await svc.approveExpense(members.owner, b.id)).status, 'approved');
  });

  test('a same-team admin can reject with a note', async () => {
    const e = await svc.createExpense(members.m3, claim({ submit: true }));
    assert.equal((await svc.rejectExpense(members.admin, e.id, 'Missing receipt')).status, 'rejected');
  });

  test('members cannot approve, reject or reimburse a teammate’s claim', async () => {
    const e = await svc.createExpense(members.m3, claim({ submit: true }));
    await assertStatus(() => svc.approveExpense(members.m4, e.id), 403);
    await assertStatus(() => svc.rejectExpense(members.m4, e.id, 'no'), 403);
    await assertStatus(() => svc.reimburseExpense(members.m4, e.id), 403);
    assert.equal(svc.getExpenseDetail(members.m3, e.id).expense.status, 'submitted');
  });

  test('an admin/owner of another team cannot approve, reject or reimburse (404)', async () => {
    const e = await svc.createExpense(members.m3, claim({ submit: true }));
    await hidden(() => svc.approveExpense(members.outsider, e.id));
    await hidden(() => svc.rejectExpense(members.outsider, e.id, 'no'));
    await hidden(() => svc.reimburseExpense(members.outsider, e.id));
    assert.equal(svc.getExpenseDetail(members.m3, e.id).expense.status, 'submitted');
  });

  test('another team cannot reimburse an approved claim or move money (404)', async () => {
    const e = await svc.createExpense(members.m3, claim({ submit: true }));
    await svc.approveExpense(members.admin, e.id);
    await hidden(() => svc.reimburseExpense(members.outsider, e.id));
    assert.equal(svc.getExpenseDetail(members.m3, e.id).expense.status, 'approved');
  });

  test('bulk approve cannot touch another team’s claims', async () => {
    const e = await svc.createExpense(members.m3, claim({ submit: true }));
    await svc.bulkApprove(members.outsider, [e.id]);
    await new Promise((r) => setImmediate(r));
    assert.equal(svc.getExpenseDetail(members.m3, e.id).expense.status, 'submitted');
  });
});
