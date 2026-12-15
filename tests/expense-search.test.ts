import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const svc = await import('../src/lib/expenses/service');
const { PAGE_SIZE } = await import('../src/lib/core/constants');

before(seedTeam);

const claim = (overrides: Record<string, unknown> = {}) => ({
  amount: 100,
  currency: 'INR',
  category: 'Food',
  merchant: 'Cafe',
  spentOn: daysAgo(2),
  ...overrides,
});

describe('A-3: expense search and filters', () => {
  test('search matches merchant and description (partial, case-insensitive)', async () => {
    await svc.createExpense(members.m3, claim({ merchant: 'Taj Hotels Mumbai', description: 'Client dinner' }));
    await svc.createExpense(members.m3, claim({ merchant: 'Uber', description: 'Airport transfer to hotel' }));

    const byMerchant = svc.listExpenses(members.m3, { q: 'taj' });
    assert.ok(byMerchant.items.some((e) => /taj/i.test(e.merchant)));
    assert.ok(byMerchant.items.every((e) => /taj/i.test(e.merchant) || /taj/i.test(e.description)));

    const byDesc = svc.listExpenses(members.m3, { q: 'AIRPORT' });
    assert.ok(byDesc.items.some((e) => /airport/i.test(e.description)));
  });

  test('combining status and category returns matching claims (regression for swapped params)', async () => {
    const target = await svc.createExpense(
      members.m4,
      claim({ category: 'Software', merchant: 'JetBrains', amount: 200, submit: true }),
    );
    await svc.approveExpense(members.admin, target.id);

    // Unrelated noise that would match one filter but not both
    await svc.createExpense(members.m4, claim({ category: 'Software', merchant: 'Noise Soft', submit: true }));
    await svc.createExpense(members.m3, claim({ category: 'Food', merchant: 'Noise Food', submit: true }));
    await svc.approveExpense(members.admin, (await svc.createExpense(members.m3, claim({ category: 'Food', submit: true }))).id);

    const page = svc.listExpenses(members.admin, { status: 'approved', category: 'Software' });
    assert.ok(page.total >= 1, 'expected at least the JetBrains claim');
    assert.ok(page.items.every((e) => e.status === 'approved' && e.category === 'Software'));
    assert.ok(page.items.some((e) => e.id === target.id));
  });

  test('combining person, status, category and text still works', async () => {
    const e = await svc.createExpense(
      members.m4,
      claim({ category: 'Travel', merchant: 'Cleartrip Booking', description: 'Delhi hop', amount: 3000, submit: true }),
    );

    const page = svc.listExpenses(members.admin, {
      userId: members.m4.userId,
      status: 'submitted',
      category: 'Travel',
      q: 'cleartrip',
    });
    assert.ok(page.items.some((x) => x.id === e.id));
    assert.ok(page.items.every((x) => x.user_id === members.m4.userId && x.status === 'submitted' && x.category === 'Travel'));
  });

  test('no matching results returns an empty page', () => {
    const page = svc.listExpenses(members.admin, { q: 'zzz-no-such-merchant-xyz' });
    assert.equal(page.total, 0);
    assert.equal(page.items.length, 0);
    assert.equal(page.nextCursor, null);
  });

  test('empty and whitespace-only search is ignored (same as no q)', async () => {
    await svc.createExpense(members.m3, claim({ merchant: 'Whitespace Probe' }));
    const all = svc.listExpenses(members.m3, {});
    const empty = svc.listExpenses(members.m3, { q: '' });
    const spaces = svc.listExpenses(members.m3, { q: '   ' });
    assert.equal(empty.total, all.total);
    assert.equal(spaces.total, all.total);
  });

  test('pagination with filters neither skips nor duplicates matching rows', async () => {
    const tag = `PageProbe-${Date.now()}`;
    const ids: number[] = [];
    for (let i = 0; i < PAGE_SIZE + 5; i++) {
      const e = await svc.createExpense(
        members.m3,
        claim({
          merchant: `${tag} ${i}`,
          category: 'Office',
          spentOn: daysAgo(Math.min(i, 80)),
        }),
      );
      ids.push(e.id);
    }

    const first = svc.listExpenses(members.admin, { category: 'Office', q: tag });
    assert.equal(first.items.length, PAGE_SIZE);
    assert.ok(first.nextCursor);
    assert.ok(first.total >= PAGE_SIZE + 5);

    const second = svc.listExpenses(members.admin, { category: 'Office', q: tag, cursor: first.nextCursor! });
    assert.ok(second.items.length >= 5);

    const seen = new Set<number>();
    for (const e of [...first.items, ...second.items]) {
      assert.ok(!seen.has(e.id), `duplicate id ${e.id} across pages`);
      seen.add(e.id);
      assert.equal(e.category, 'Office');
      assert.ok(e.merchant.includes(tag));
    }
    assert.ok(ids.every((id) => seen.has(id)), 'every created claim should appear across pages');
  });
});
