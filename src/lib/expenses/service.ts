import { audit } from '../audit/log';
import { can, requirePermission } from '../auth/permissions';
import type { Member } from '../auth/session';
import { evaluateBudgetAlerts } from '../budgets/alerts';
import { CATEGORIES, CURRENCIES } from '../core/constants';
import { assertFound, conflict, forbidden, notFound, unprocessable } from '../core/errors';
import { formatINR, MAX_EXPENSE_RUPEES } from '../core/money';
import { v, parse } from '../core/validate';
import { tx } from '../db';
import { convertToPaise } from '../fx/rates';
import { notify } from '../notifications/service';
import { teamApproverIds } from '../teams/service';
import { getPaymentDetail, recordStatusChange } from '../payments/service';
import { creditReimbursement } from '../wallet/service';
import { isEditable, submissionProblems } from './policy';
import {
  deleteExpenseRow,
  getExpense,
  insertExpense,
  listEvents,
  recordCreated,
  recordTransition,
  searchExpenses,
  updateExpenseFields,
} from './repo';
import { STATUSES, type Expense, type ExpenseFilters, type ExpensePatch, type NewExpense } from './types';
import { assertTransition } from './workflow';

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const newExpenseSchema = v.object({
  amount: v.number({ positive: true, max: MAX_EXPENSE_RUPEES }),
  currency: v.oneOf(CURRENCIES),
  category: v.oneOf(CATEGORIES),
  merchant: v.string({ min: 1, max: 120 }),
  description: v.string({ max: 500 }).optional(),
  spentOn: v.date(),
  submit: v.boolean().optional(),
});

const patchSchema = v.object({
  amount: v.number({ positive: true, max: MAX_EXPENSE_RUPEES }).optional(),
  currency: v.oneOf(CURRENCIES).optional(),
  category: v.oneOf(CATEGORIES).optional(),
  merchant: v.string({ min: 1, max: 120 }).optional(),
  description: v.string({ max: 500 }).optional(),
  spentOn: v.date().optional(),
});

export const filtersSchema = v.object({
  userId: v.number({ integer: true, positive: true }).optional(),
  status: v.oneOf(STATUSES).optional(),
  category: v.oneOf(CATEGORIES).optional(),
  from: v.date().optional(),
  to: v.date().optional(),
  q: v.string({ max: 100 }).optional(),
  cursor: v.string({ max: 500 }).optional(),
});

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

/**
 * Loads an expense the member is allowed to see: their own, or — for admins —
 * anyone's in their team. Hidden expenses look like missing ones.
 */
function loadVisible(member: Member, id: number): Expense {
  const expense = getExpense(id);
  if (!expense) throw notFound('Expense');

  const isOwn = expense.user_id === member.userId;
  const sameTeam = expense.team_id === member.teamId;
  if (!sameTeam || !(isOwn || can(member, 'expense.view_team'))) throw notFound('Expense');

  return expense;
}

function loadOwn(member: Member, id: number): Expense {
  const expense = loadVisible(member, id);
  if (expense.user_id !== member.userId) throw forbidden('Only the person who made this claim can change it');
  return expense;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function listExpenses(member: Member, raw: Record<string, unknown>) {
  const input = parse(filtersSchema, raw);
  const filters: ExpenseFilters = { ...input, teamId: member.teamId };
  if (!can(member, 'expense.view_team')) filters.userId = member.userId;
  return searchExpenses(filters);
}

export function getExpenseDetail(member: Member, id: number) {
  const expense = loadVisible(member, id);
  const payment = expense.submitted_at ? getPaymentDetail(member, id) : null;
  return {
    expense,
    events: listEvents(id),
    problems: expense.status === 'draft' || expense.status === 'rejected' ? submissionProblems(expense) : [],
    canEdit: expense.user_id === member.userId && isEditable(expense),
    canDecide: can(member, 'expense.approve') && expense.user_id !== member.userId,
    payment,
  };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export async function createExpense(
  member: Member,
  raw: unknown,
  opts: { source?: 'app' | 'recurring'; recurringId?: number } = {},
): Promise<Expense> {
  const input: NewExpense = parse(newExpenseSchema, raw);
  const { paise, rate } = await convertToPaise(input.amount, input.currency);

  const id = tx(() => {
    const newId = insertExpense({
      teamId: member.teamId,
      userId: member.userId,
      amountPaise: paise,
      originalAmount: input.amount,
      currency: input.currency,
      fxRate: rate,
      category: input.category,
      merchant: input.merchant,
      description: input.description ?? '',
      spentOn: input.spentOn,
      source: opts.source ?? 'app',
      recurringId: opts.recurringId ?? null,
    });
    recordCreated(newId, member.userId);
    return newId;
  });

  audit(member, 'expense.create', 'expense', id, { amount: paise, category: input.category });
  if (input.submit) return submitExpense(member, id);
  return assertFound(getExpense(id), 'Expense');
}

export async function updateExpense(member: Member, id: number, raw: unknown): Promise<Expense> {
  const patch: ExpensePatch = parse(patchSchema, raw);
  const expense = loadOwn(member, id);
  if (!isEditable(expense)) throw conflict('This expense can no longer be edited');

  const fields: Record<string, string | number> = {};
  if (patch.category) fields.category = patch.category;
  if (patch.merchant !== undefined) fields.merchant = patch.merchant;
  if (patch.description !== undefined) fields.description = patch.description;
  if (patch.spentOn) fields.spent_on = patch.spentOn;

  if (patch.amount !== undefined || patch.currency !== undefined) {
    const amount = patch.amount ?? expense.original_amount;
    const currency = patch.currency ?? expense.currency;
    const { paise, rate } = await convertToPaise(amount, currency);
    Object.assign(fields, { amount_paise: paise, original_amount: amount, currency, fx_rate: rate });
  }

  updateExpenseFields(id, fields);
  audit(member, 'expense.update', 'expense', id, { fields: Object.keys(fields) });
  return assertFound(getExpense(id), 'Expense');
}

export async function submitExpense(member: Member, id: number): Promise<Expense> {
  const expense = loadOwn(member, id);
  assertTransition(expense.status, 'submitted');

  const problems = submissionProblems(expense);
  if (problems.length) throw unprocessable('This claim cannot be submitted yet', problems);

  recordTransition(expense, 'submitted', member.userId);
  recordStatusChange(id, member.userId, expense.status, 'submitted');
  audit(member, 'expense.submit', 'expense', id);

  const approvers = teamApproverIds(member.teamId).filter((uid) => uid !== member.userId);
  for (const uid of approvers) {
    await notify(
      uid,
      'expense.submitted',
      `${member.name} submitted a claim`,
      `${expense.merchant} · ${formatINR(expense.amount_paise)}`,
      `/expenses/${id}`,
    );
  }
  return assertFound(getExpense(id), 'Expense');
}

export async function approveExpense(member: Member, id: number, note: string | null = null): Promise<Expense> {
  requirePermission(member, 'expense.approve');
  const expense = loadVisible(member, id);
  if (expense.user_id === member.userId) throw forbidden('You cannot approve your own claim');
  assertTransition(expense.status, 'approved');

  recordTransition(expense, 'approved', member.userId, note);
  recordStatusChange(id, member.userId, expense.status, 'approved');
  audit(member, 'expense.approve', 'expense', id, { amount: expense.amount_paise });

  await notify(
    expense.user_id,
    'expense.approved',
    'Your claim was approved',
    `${expense.merchant} · ${formatINR(expense.amount_paise)}`,
    `/expenses/${id}`,
  );
  await evaluateBudgetAlerts({ ...expense, status: 'approved' });
  return assertFound(getExpense(id), 'Expense');
}

export async function rejectExpense(member: Member, id: number, note: string): Promise<Expense> {
  requirePermission(member, 'expense.approve');
  const expense = loadVisible(member, id);
  if (expense.user_id === member.userId) throw forbidden('You cannot reject your own claim');
  assertTransition(expense.status, 'rejected');
  if (!note.trim()) throw unprocessable('Please say why the claim is being rejected');

  recordTransition(expense, 'rejected', member.userId, note.trim());
  recordStatusChange(id, member.userId, expense.status, 'rejected');
  audit(member, 'expense.reject', 'expense', id, { note });

  await notify(expense.user_id, 'expense.rejected', 'Your claim was rejected', note, `/expenses/${id}`);
  return assertFound(getExpense(id), 'Expense');
}

export async function reimburseExpense(member: Member, id: number): Promise<Expense> {
  requirePermission(member, 'expense.reimburse');
  // Visibility check up front (404 for hidden claims). The amount actually
  // credited is taken only from a fresh read inside the transaction below.
  loadVisible(member, id);

  const paidPaise = tx(() => {
    const expense = loadVisible(member, id);
    assertTransition(expense.status, 'reimbursed');
    // Authoritative amount from the row the manager approved. The client never
    // supplies a reimbursement amount, and post-approval edits are blocked.
    creditReimbursement(expense.user_id, expense.amount_paise, expense.id, member.userId);
    recordTransition(expense, 'reimbursed', member.userId);
    recordStatusChange(expense.id, member.userId, expense.status, 'reimbursed');
    return expense.amount_paise;
  });

  const expense = assertFound(getExpense(id), 'Expense');
  audit(member, 'expense.reimburse', 'expense', id, { amount: paidPaise });

  await notify(
    expense.user_id,
    'expense.reimbursed',
    `${formatINR(paidPaise)} added to your wallet`,
    expense.merchant,
    '/wallet',
  );
  return expense;
}

/** Approves several claims at once. Failures are reported per claim. */
export async function bulkApprove(member: Member, ids: number[], note: string | null = null) {
  requirePermission(member, 'expense.approve');
  const approved: number[] = [];
  const failed: { id: number; error: string }[] = [];

  // Must await each claim sequentially. `forEach(async …)` returned before any
  // approval finished, so the UI always saw `approved: []` ("Approved 0 of N")
  // even when claims had succeeded.
  for (const id of ids) {
    try {
      await approveExpense(member, id, note);
      approved.push(id);
    } catch (err) {
      failed.push({ id, error: (err as Error).message });
    }
  }

  audit(member, 'expense.bulk_approve', 'expense', null, { ids, approved, failed });
  return { requested: ids.length, approved, failed };
}

export function deleteExpense(member: Member, id: number): void {
  const expense = loadOwn(member, id);
  if (expense.status !== 'draft') throw conflict('Only drafts can be deleted');
  deleteExpenseRow(id);
  audit(member, 'expense.delete', 'expense', id);
}
