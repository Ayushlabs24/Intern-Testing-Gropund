import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const svc = await import('../src/lib/expenses/service');
const { HttpError } = await import('../src/lib/core/errors');

before(seedTeam);

const claim = (overrides: Record<string, unknown> = {}) => ({
  amount: 500,
  currency: 'INR',
  category: 'Food',
  merchant: 'Bulk Cafe',
  spentOn: daysAgo(1),
  ...overrides,
});

describe('A-4: bulk approval reporting', () => {
  test('all eligible claims are approved and reported', async () => {
    const a = await svc.createExpense(members.m3, claim({ submit: true, merchant: 'A' }));
    const b = await svc.createExpense(members.m4, claim({ submit: true, merchant: 'B' }));

    const res = await svc.bulkApprove(members.admin, [a.id, b.id], 'batch');
    assert.equal(res.requested, 2);
    assert.deepEqual(res.approved.sort((x, y) => x - y), [a.id, b.id].sort((x, y) => x - y));
    assert.equal(res.failed.length, 0);
    assert.equal(svc.getExpenseDetail(members.admin, a.id).expense.status, 'approved');
    assert.equal(svc.getExpenseDetail(members.admin, b.id).expense.status, 'approved');
  });

  test('all invalid claims are reported as failed and left unchanged', async () => {
    const draft = await svc.createExpense(members.m3, claim({ merchant: 'Drafty' }));
    const rejected = await svc.createExpense(members.m4, claim({ submit: true, merchant: 'RejectMe' }));
    await svc.rejectExpense(members.admin, rejected.id, 'no');

    const res = await svc.bulkApprove(members.admin, [draft.id, rejected.id]);
    assert.equal(res.requested, 2);
    assert.equal(res.approved.length, 0);
    assert.equal(res.failed.length, 2);
    assert.ok(res.failed.every((f) => [draft.id, rejected.id].includes(f.id)));
    assert.equal(svc.getExpenseDetail(members.admin, draft.id).expense.status, 'draft');
    assert.equal(svc.getExpenseDetail(members.admin, rejected.id).expense.status, 'rejected');
  });

  test('mixed batch: eligible succeed, ineligible fail, response matches DB (Approved N of M)', async () => {
    const ok1 = await svc.createExpense(members.m3, claim({ submit: true, merchant: 'Ok1' }));
    const ok2 = await svc.createExpense(members.m4, claim({ submit: true, merchant: 'Ok2' }));
    const already = await svc.createExpense(members.m3, claim({ submit: true, merchant: 'Already' }));
    await svc.approveExpense(members.admin, already.id);

    const res = await svc.bulkApprove(members.admin, [ok1.id, already.id, ok2.id]);
    assert.equal(res.requested, 3);
    assert.equal(res.approved.length, 2);
    assert.ok(res.approved.includes(ok1.id));
    assert.ok(res.approved.includes(ok2.id));
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].id, already.id);

    // This is the flash string the UI builds: "Approved 2 of 3"
    assert.equal(`Approved ${res.approved.length} of ${res.requested}`, 'Approved 2 of 3');

    assert.equal(svc.getExpenseDetail(members.admin, ok1.id).expense.status, 'approved');
    assert.equal(svc.getExpenseDetail(members.admin, ok2.id).expense.status, 'approved');
    assert.equal(svc.getExpenseDetail(members.admin, already.id).expense.status, 'approved');
  });

  test('already-approved and rejected claims fail with a clear error and stay put', async () => {
    const approved = await svc.createExpense(members.m4, claim({ submit: true }));
    await svc.approveExpense(members.admin, approved.id);
    const rejected = await svc.createExpense(members.m4, claim({ submit: true }));
    await svc.rejectExpense(members.admin, rejected.id, 'nope');

    const res = await svc.bulkApprove(members.admin, [approved.id, rejected.id]);
    assert.equal(res.approved.length, 0);
    assert.equal(res.failed.length, 2);
    assert.ok(res.failed.every((f) => f.error.length > 0));
    assert.equal(svc.getExpenseDetail(members.admin, approved.id).expense.status, 'approved');
    assert.equal(svc.getExpenseDetail(members.admin, rejected.id).expense.status, 'rejected');
  });

  test('unauthorized member cannot bulk approve', async () => {
    const e = await svc.createExpense(members.m4, claim({ submit: true }));
    await assert.rejects(
      () => svc.bulkApprove(members.m3, [e.id]),
      (err: unknown) => err instanceof HttpError && err.status === 403,
    );
    assert.equal(svc.getExpenseDetail(members.m4, e.id).expense.status, 'submitted');
  });

  test('cross-team ids are reported as failed (404) and not approved', async () => {
    const foreign = await svc.createExpense(members.outsider, claim({ submit: true }));
    const local = await svc.createExpense(members.m4, claim({ submit: true }));

    const res = await svc.bulkApprove(members.admin, [foreign.id, local.id]);
    assert.deepEqual(res.approved, [local.id]);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].id, foreign.id);
    assert.match(res.failed[0].error, /not found/i);
    assert.equal(svc.getExpenseDetail(members.outsider, foreign.id).expense.status, 'submitted');
  });
});
