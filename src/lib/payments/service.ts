import { audit } from '../audit/log';
import { can, requirePermission } from '../auth/permissions';
import type { Member } from '../auth/session';
import { conflict, forbidden, notFound, unprocessable } from '../core/errors';
import { formatINR } from '../core/money';
import { todayIn } from '../core/time';
import { parse, v } from '../core/validate';
import { db, nowIso, tx } from '../db';
import { getExpense } from '../expenses/repo';
import type { Expense } from '../expenses/types';
import { notify } from '../notifications/service';
import { teamApproverIds } from '../teams/service';
import {
  FOLLOW_UP_INTERVAL_DAYS,
  ageDaysSince,
  daysBetween,
  isPendingPayment,
  overdueDays,
  scorePayment,
  teamDate,
  type PriorityLevel,
} from './priority';

export interface PaymentRow {
  expenseId: number;
  userId: number;
  userName: string;
  merchant: string;
  category: string;
  amountPaise: number;
  status: string;
  submittedAt: string;
  ageDays: number;
  overdueDays: number;
  followUpCount: number;
  score: number;
  level: PriorityLevel;
  canFollowUp: boolean;
  nextFollowUpOn: string | null;
  openFollowUpId: number | null;
}

export interface FollowUpRow {
  id: number;
  expenseId: number;
  userId: number;
  userName: string;
  message: string;
  createdAt: string;
  response: { id: number; actorName: string; body: string; createdAt: string } | null;
}

export interface HistoryRow {
  id: number;
  kind: 'followup' | 'response' | 'status_change' | 'priority_update';
  note: string;
  actorName: string | null;
  createdAt: string;
}

const followUpSchema = v.object({
  message: v.string({ min: 3, max: 500 }),
});
const responseSchema = v.object({
  body: v.string({ min: 3, max: 500 }),
});

const pendingStmt = db.prepare(`
  SELECT e.*, u.name AS user_name
  FROM expenses e JOIN users u ON u.id = e.user_id
  WHERE e.team_id = ? AND e.status IN ('submitted', 'approved')
    AND (? IS NULL OR e.user_id = ?)
  ORDER BY e.id
`);

const followUpsStmt = db.prepare(`
  SELECT f.id, f.expense_id AS expenseId, f.user_id AS userId, u.name AS userName,
         f.message, f.created_at AS createdAt
  FROM payment_follow_ups f JOIN users u ON u.id = f.user_id
  WHERE f.expense_id = ?
  ORDER BY f.id
`);

const responseStmt = db.prepare(`
  SELECT r.id, r.follow_up_id AS followUpId, u.name AS actorName, r.body, r.created_at AS createdAt
  FROM payment_follow_up_responses r JOIN users u ON u.id = r.actor_id
  WHERE r.follow_up_id = ?
`);

const historyStmt = db.prepare(`
  SELECT h.id, h.kind, h.note, u.name AS actorName, h.created_at AS createdAt
  FROM payment_history h LEFT JOIN users u ON u.id = h.actor_id
  WHERE h.expense_id = ?
  ORDER BY h.id
`);

const lastFollowUpStmt = db.prepare(`
  SELECT id, created_at AS createdAt FROM payment_follow_ups
  WHERE expense_id = ? ORDER BY id DESC LIMIT 1
`);

const followUpCountStmt = db.prepare(`SELECT COUNT(*) AS n FROM payment_follow_ups WHERE expense_id = ?`);
const openFollowUpStmt = db.prepare(`
  SELECT f.id FROM payment_follow_ups f
  LEFT JOIN payment_follow_up_responses r ON r.follow_up_id = f.id
  WHERE f.expense_id = ? AND r.id IS NULL
  ORDER BY f.id DESC LIMIT 1
`);
const priorityStmt = db.prepare(`SELECT * FROM payment_priorities WHERE expense_id = ?`);
const upsertPriorityStmt = db.prepare(`
  INSERT INTO payment_priorities (expense_id, team_id, score, level, age_days, overdue_days, follow_up_count, updated_at)
  VALUES (@expenseId, @teamId, @score, @level, @ageDays, @overdueDays, @followUpCount, @updatedAt)
  ON CONFLICT(expense_id) DO UPDATE SET
    score = excluded.score,
    level = excluded.level,
    age_days = excluded.age_days,
    overdue_days = excluded.overdue_days,
    follow_up_count = excluded.follow_up_count,
    updated_at = excluded.updated_at
`);
const deletePriorityStmt = db.prepare(`DELETE FROM payment_priorities WHERE expense_id = ?`);
const insertHistoryStmt = db.prepare(`
  INSERT INTO payment_history (expense_id, actor_id, kind, note, created_at) VALUES (?, ?, ?, ?, ?)
`);
const insertFollowUpStmt = db.prepare(`
  INSERT INTO payment_follow_ups (expense_id, team_id, user_id, message, created_at) VALUES (?, ?, ?, ?, ?)
`);
const insertResponseStmt = db.prepare(`
  INSERT INTO payment_follow_up_responses (follow_up_id, expense_id, actor_id, body, created_at) VALUES (?, ?, ?, ?, ?)
`);

function loadVisibleExpense(member: Member, expenseId: number): Expense {
  const expense = getExpense(expenseId);
  if (!expense || expense.team_id !== member.teamId) throw notFound('Payment');
  if (expense.user_id !== member.userId && !can(member, 'expense.view_team')) throw notFound('Payment');
  return expense;
}

function addHistory(expenseId: number, actorId: number | null, kind: HistoryRow['kind'], note: string) {
  insertHistoryStmt.run(expenseId, actorId, kind, note, nowIso());
}

function followUpState(expense: Expense, today = todayIn()) {
  const submittedAt = expense.submitted_at;
  if (!submittedAt || !isPendingPayment(expense.status)) {
    return { canFollowUp: false, nextFollowUpOn: null as string | null, ageDays: 0 };
  }
  const ageDays = ageDaysSince(submittedAt, today);
  const last = lastFollowUpStmt.get(expense.id) as { id: number; createdAt: string } | undefined;
  if (ageDays < FOLLOW_UP_INTERVAL_DAYS) {
    const next = addDaysSafe(teamDate(submittedAt), FOLLOW_UP_INTERVAL_DAYS);
    return { canFollowUp: false, nextFollowUpOn: next, ageDays };
  }
  if (last) {
    const since = daysBetween(teamDate(last.createdAt), today);
    if (since < FOLLOW_UP_INTERVAL_DAYS) {
      return { canFollowUp: false, nextFollowUpOn: addDaysSafe(teamDate(last.createdAt), FOLLOW_UP_INTERVAL_DAYS), ageDays };
    }
  }
  return { canFollowUp: true, nextFollowUpOn: null, ageDays };
}

function addDaysSafe(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function recalculateExpense(expenseId: number, actorId: number | null = null, today = todayIn()) {
  const expense = getExpense(expenseId);
  if (!expense) return null;
  if (!isPendingPayment(expense.status) || !expense.submitted_at) {
    const existing = priorityStmt.get(expenseId) as { level: string } | undefined;
    if (existing) {
      deletePriorityStmt.run(expenseId);
      addHistory(expenseId, actorId, 'priority_update', `Priority cleared because the payment is ${expense.status}.`);
    }
    return null;
  }

  const followUpCount = (followUpCountStmt.get(expenseId) as { n: number }).n;
  const ageDays = ageDaysSince(expense.submitted_at, today);
  const overdue = overdueDays(ageDays);
  const scored = scorePayment({
    ageDays,
    overdueDays: overdue,
    amountPaise: expense.amount_paise,
    followUpCount,
  });
  const previous = priorityStmt.get(expenseId) as { level: PriorityLevel; score: number } | undefined;
  upsertPriorityStmt.run({
    expenseId,
    teamId: expense.team_id,
    score: scored.score,
    level: scored.level,
    ageDays: scored.ageDays,
    overdueDays: scored.overdueDays,
    followUpCount,
    updatedAt: nowIso(),
  });
  if (!previous || previous.level !== scored.level) {
    addHistory(
      expenseId,
      actorId,
      'priority_update',
      previous
        ? `Priority changed from ${previous.level} to ${scored.level} (score ${scored.score}).`
        : `Priority set to ${scored.level} (score ${scored.score}) from age ${ageDays} days, ${overdue} days overdue, ${formatINR(expense.amount_paise)}, ${followUpCount} follow-up(s).`,
    );
  }
  return scored;
}

export function recalculateTeam(teamId: number, today = todayIn()) {
  const rows = pendingStmt.all(teamId, null, null) as Expense[];
  for (const row of rows) recalculateExpense(row.id, null, today);
}

export function recordStatusChange(expenseId: number, actorId: number, from: string, to: string) {
  addHistory(expenseId, actorId, 'status_change', `Payment status changed from ${from} to ${to}.`);
  recalculateExpense(expenseId, actorId);
}

function toPaymentRow(expense: Expense & { user_name: string }, member: Member): PaymentRow {
  const scored = recalculateExpense(expense.id) ?? {
    score: 0,
    level: 'low' as PriorityLevel,
    ageDays: expense.submitted_at ? ageDaysSince(expense.submitted_at) : 0,
    overdueDays: 0,
    followUpCount: 0,
  };
  const follow = followUpState(expense);
  const open = openFollowUpStmt.get(expense.id) as { id: number } | undefined;
  return {
    expenseId: expense.id,
    userId: expense.user_id,
    userName: expense.user_name,
    merchant: expense.merchant,
    category: expense.category,
    amountPaise: expense.amount_paise,
    status: expense.status,
    submittedAt: expense.submitted_at ?? expense.created_at,
    ageDays: scored.ageDays,
    overdueDays: scored.overdueDays,
    followUpCount: scored.followUpCount,
    score: scored.score,
    level: scored.level,
    canFollowUp: expense.user_id === member.userId && follow.canFollowUp,
    nextFollowUpOn: follow.nextFollowUpOn,
    openFollowUpId: open?.id ?? null,
  };
}

export function listPayments(member: Member, level?: string) {
  requirePermission(member, 'payment.view');
  recalculateTeam(member.teamId);
  const userId = can(member, 'expense.view_team') ? null : member.userId;
  const all = (pendingStmt.all(member.teamId, userId, userId) as (Expense & { user_name: string })[])
    .map((row) => toPaymentRow(row, member))
    .sort((a, b) => b.score - a.score || b.amountPaise - a.amountPaise);
  const items = all.filter((row) => !level || row.level === level);
  return {
    items,
    counts: {
      high: all.filter((r) => r.level === 'high').length,
      medium: all.filter((r) => r.level === 'medium').length,
      low: all.filter((r) => r.level === 'low').length,
    },
    scope: userId === null ? 'team' : 'me',
  };
}

export function getPaymentDetail(member: Member, expenseId: number) {
  requirePermission(member, 'payment.view');
  const expense = loadVisibleExpense(member, expenseId);
  const payment = isPendingPayment(expense.status) ? toPaymentRow({ ...expense, user_name: expense.user_name ?? '' }, member) : null;
  if (!payment && expense.submitted_at) recalculateExpense(expenseId);
  return {
    expense,
    payment,
    followUps: listFollowUps(expenseId),
    history: historyStmt.all(expenseId) as HistoryRow[],
    canRespond: can(member, 'payment.respond') && expense.user_id !== member.userId,
  };
}

export function listFollowUps(expenseId: number): FollowUpRow[] {
  const rows = followUpsStmt.all(expenseId) as Omit<FollowUpRow, 'response'>[];
  return rows.map((row) => {
    const response = responseStmt.get(row.id) as FollowUpRow['response'] | undefined;
    return { ...row, response: response ?? null };
  });
}

export function listHistory(expenseId: number) {
  return historyStmt.all(expenseId) as HistoryRow[];
}

export async function raiseFollowUp(member: Member, expenseId: number, raw: unknown) {
  requirePermission(member, 'payment.follow_up');
  const expense = loadVisibleExpense(member, expenseId);
  if (expense.user_id !== member.userId) throw forbidden('Only the person who submitted this payment can raise a follow-up');
  if (!isPendingPayment(expense.status) || !expense.submitted_at) {
    throw conflict('Follow-ups are only available while the payment is still unresolved');
  }
  const follow = followUpState(expense);
  if (!follow.canFollowUp) {
    throw unprocessable(
      follow.nextFollowUpOn
        ? `You can raise the next follow-up on ${follow.nextFollowUpOn}`
        : 'This payment is not yet eligible for a follow-up',
    );
  }
  const input = parse(followUpSchema, raw);
  const id = tx(() => {
    const followUpId = Number(insertFollowUpStmt.run(expense.id, expense.team_id, member.userId, input.message, nowIso()).lastInsertRowid);
    addHistory(expense.id, member.userId, 'followup', input.message);
    recalculateExpense(expense.id, member.userId);
    return followUpId;
  });
  audit(member, 'payment.follow_up', 'expense', expense.id, { followUpId: id });

  const approvers = teamApproverIds(member.teamId).filter((uid) => uid !== member.userId);
  for (const uid of approvers) {
    await notify(
      uid,
      'payment.follow_up',
      `${member.name} raised a payment follow-up`,
      `${expense.merchant} · ${formatINR(expense.amount_paise)} · ${input.message}`,
      `/payments`,
    );
  }
  return getPaymentDetail(member, expenseId);
}

export async function respondToFollowUp(member: Member, followUpId: number, raw: unknown) {
  requirePermission(member, 'payment.respond');
  const followUp = db.prepare(`SELECT * FROM payment_follow_ups WHERE id = ?`).get(followUpId) as
    | { id: number; expense_id: number; team_id: number; user_id: number }
    | undefined;
  if (!followUp || followUp.team_id !== member.teamId) throw notFound('Follow-up');
  const expense = loadVisibleExpense(member, followUp.expense_id);
  if (expense.user_id === member.userId) throw forbidden('You cannot respond to your own follow-up');
  const existing = responseStmt.get(followUpId);
  if (existing) throw conflict('This follow-up already has a response');
  const input = parse(responseSchema, raw);

  tx(() => {
    insertResponseStmt.run(followUpId, expense.id, member.userId, input.body, nowIso());
    addHistory(expense.id, member.userId, 'response', input.body);
  });
  audit(member, 'payment.response', 'expense', expense.id, { followUpId });
  await notify(
    expense.user_id,
    'payment.response',
    'An admin responded to your payment follow-up',
    input.body,
    `/expenses/${expense.id}`,
  );
  return getPaymentDetail(member, expense.id);
}

export function deletePaymentRecords(expenseId: number) {
  db.prepare('DELETE FROM payment_follow_up_responses WHERE expense_id = ?').run(expenseId);
  db.prepare('DELETE FROM payment_follow_ups WHERE expense_id = ?').run(expenseId);
  db.prepare('DELETE FROM payment_history WHERE expense_id = ?').run(expenseId);
  db.prepare('DELETE FROM payment_priorities WHERE expense_id = ?').run(expenseId);
}
