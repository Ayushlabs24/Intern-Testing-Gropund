import assert from 'node:assert/strict';
import { before, describe, test } from 'node:test';
import { daysAgo, members, seedTeam } from './helpers';

const { askAssistant } = await import('../src/lib/assistant/ask');
const { buildSnapshot } = await import('../src/lib/assistant/snapshot');
const { buildCorpus } = await import('../src/lib/assistant/rag');
const expenses = await import('../src/lib/expenses/service');
const budgets = await import('../src/lib/budgets/service');
const { db } = await import('./helpers');

before(() => {
  seedTeam();
  db.prepare(
    `INSERT INTO employee_profiles (user_id, department, title, employee_code, location) VALUES
     (1, 'Leadership', 'Owner', 'T-1', 'Bengaluru'),
     (2, 'Finance', 'Admin', 'T-2', 'Bengaluru'),
     (3, 'Engineering', 'Engineer', 'T-3', 'Bengaluru'),
     (4, 'Marketing', 'Marketer', 'T-4', 'Pune'),
     (5, 'Leadership', 'Owner', 'T-5', 'Hyderabad')`,
  ).run();
});

describe('financial assistant', () => {
  test('member can ask about personal spend and budgets', async () => {
    const claim = await expenses.createExpense(members.m3, {
      amount: 1200,
      currency: 'INR',
      category: 'Food',
      merchant: 'Cafe',
      spentOn: daysAgo(1),
    });
    await expenses.submitExpense(members.m3, claim.id);
    await expenses.approveExpense(members.admin, claim.id);
    budgets.saveBudget(members.admin, { category: 'Food', amount: 2000, userId: 3 });

    const spent = await askAssistant(members.m3, 'How much have I spent this month?');
    assert.equal(spent.engine, 'retrieval');
    assert.equal(spent.scope, 'me');
    assert.ok(spent.sources.length > 0);
    assert.match(spent.answer, /You have/);
    assert.match(spent.answer, /₹1,200\.00|1,200/);

    const budget = await askAssistant(members.m3, 'Am I exceeding my personal budget?');
    assert.match(budget.answer, /Food/);
    assert.match(budget.answer, /within budget|not exceeding/i);
  });

  test('member cannot see company category leadership or another team', async () => {
    const company = await askAssistant(members.m3, 'Which category accounts for most of our company expenses?');
    assert.equal(company.scope, 'me');
    assert.match(company.answer, /admins and owners|Your own top category/i);
    assert.doesNotMatch(company.answer, /Member Four|Outsider/);
  });

  test('admin can analyse company categories, departments and remaining budget', async () => {
    const travel = await expenses.createExpense(members.m4, {
      amount: 4500,
      currency: 'INR',
      category: 'Travel',
      merchant: 'Uber',
      spentOn: daysAgo(2),
    });
    await expenses.submitExpense(members.m4, travel.id);
    await expenses.approveExpense(members.owner, travel.id);
    budgets.saveBudget(members.admin, { category: 'Travel', amount: 10000 });

    const top = await askAssistant(members.admin, 'Which category accounts for most of our company expenses?');
    assert.equal(top.scope, 'team');
    assert.match(top.answer, /Travel|Food/);

    const dept = await askAssistant(members.admin, 'How much budget is remaining for the marketing department?');
    assert.match(dept.answer, /Marketing/);
    assert.match(dept.answer, /remaining|spent/i);
  });

  test('member retrieval corpus stays personal', () => {
    const snapshot = buildSnapshot(members.m3);
    const corpus = buildCorpus(snapshot, members.m3);
    const blob = corpus.map((doc) => `${doc.title} ${doc.text}`).join('\n');
    assert.equal(snapshot.scope, 'me');
    assert.match(blob, /personal figures only/i);
    assert.doesNotMatch(blob, /Company spend|Employee spend|Department spend/);
    assert.doesNotMatch(blob, /Member Four|Outsider/);
  });

  test('owner personal question stays personal even with team access', async () => {
    const result = await askAssistant(members.owner, 'How much have I spent this month?');
    assert.equal(result.scope, 'me');
    assert.match(result.answer, /You have/);
  });
});
