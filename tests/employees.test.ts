import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const employees = await import('../src/lib/employees/service');
const { askEmployees } = await import('../src/lib/employees/ask');
const expenses = await import('../src/lib/expenses/service');
const { HttpError } = await import('../src/lib/core/errors');

before(seedTeam);

async function assertStatus(fn: () => unknown, status: number) {
  await assert.rejects(
    async () => fn(),
    (err: unknown) => err instanceof HttpError && err.status === status,
  );
}

describe('employee financial management', () => {
  test('members and admins cannot list employees', async () => {
    await assertStatus(() => employees.listEmployees(members.m3), 403);
    await assertStatus(() => employees.listEmployees(members.admin), 403);
  });

  test('owner can list team profiles with spend totals', async () => {
    const draft = await expenses.createExpense(members.m3, {
      amount: 1200,
      currency: 'INR',
      category: 'Food',
      merchant: 'Cafe',
      spentOn: daysAgo(2),
    });
    await expenses.submitExpense(members.m3, draft.id);

    const rows = employees.listEmployees(members.owner) as { userId: number; name: string; pendingCount: number; department: string }[];
    assert.equal(rows.length, 4);
    assert.ok(rows.every((r) => r.department));
    const member = rows.find((r) => r.userId === 3);
    assert.equal(member?.name, 'Member Three');
    assert.ok((member?.pendingCount ?? 0) >= 1);
  });

  test('owner cannot open another team’s employee', async () => {
    await assertStatus(() => employees.getEmployeeDetail(members.owner, 5), 404);
    await assertStatus(() => employees.employeeCalendar(members.outsider, 3, '2026-12'), 404);
  });

  test('calendar includes daily expenses and assigned subscriptions', async () => {
    const spentOn = '2026-12-10';
    await expenses.createExpense(members.m4, {
      amount: 800,
      currency: 'INR',
      category: 'Travel',
      merchant: 'Uber',
      spentOn,
    });
    employees.createSubscription(members.owner, {
      userId: 4,
      name: 'Design Suite',
      vendor: 'Figma',
      cost: 999,
      billingCycle: 'monthly',
      renewalOn: '2026-12-22',
      notes: 'Design seat',
    });

    const cal = employees.employeeCalendar(members.owner, 4, '2026-12');
    assert.ok((cal.expenses as { merchant: string }[]).some((e) => e.merchant === 'Uber'));
    assert.ok((cal.subscriptions as { name: string }[]).some((s) => s.name === 'Design Suite'));
  });

  test('owner can mark a subscription unused', () => {
    const created = employees.createSubscription(members.owner, {
      userId: 3,
      name: 'Idle Tool',
      vendor: 'Example',
      cost: 500,
      billingCycle: 'yearly',
      renewalOn: '2027-01-15',
    });
    assert.ok(created);
    const updated = employees.updateSubscription(members.owner, created!.id, { status: 'unused' });
    assert.equal(updated?.status, 'unused');
    assert.ok(employees.unnecessarySubscriptions(members.owner).some((s) => s.name === 'Idle Tool'));
  });

  test('ask retrieves employee records and answers in natural language', async () => {
    employees.updateProfile(members.owner, 3, {
      department: 'Engineering',
      title: 'Software engineer',
      location: 'Bengaluru',
      phone: '9000000003',
    });
    const result = await askEmployees(members.owner, 'Give me every financial detail for Member Three, including claims and subscriptions.');
    assert.equal(result.engine, 'retrieval');
    assert.match(result.answer, /Member Three/);
    assert.match(result.answer, /Engineering|Software engineer|pending|subscription/i);
    assert.ok(result.sources.length > 0);

    const overview = await askEmployees(members.owner, 'Give me a detailed overview of every employee, including pending claims, reimbursements, spending patterns and subscriptions.');
    assert.match(overview.answer, /Member Three/);
    assert.match(overview.answer, /pending/i);
    assert.match(overview.answer, /Idle Tool|Design Suite|subscription/i);
  });

  test('member cannot ask the employee assistant', async () => {
    await assertStatus(() => askEmployees(members.m3, 'Show Kabir spending'), 403);
  });
});
