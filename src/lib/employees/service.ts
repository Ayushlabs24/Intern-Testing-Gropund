import { audit } from '../audit/log';
import { requirePermission } from '../auth/permissions';
import type { Member } from '../auth/session';
import { CATEGORIES, CURRENCIES } from '../core/constants';
import { badRequest, notFound } from '../core/errors';
import { formatINR, toPaise } from '../core/money';
import { currentMonth, monthBounds, monthsEndingAt } from '../core/time';
import { parse, v } from '../core/validate';
import { db, nowIso } from '../db';

export const BILLING_CYCLES = ['monthly', 'quarterly', 'yearly'] as const;
export const SUBSCRIPTION_STATUSES = ['active', 'unused', 'cancelled'] as const;

export interface EmployeeProfile {
  userId: number;
  name: string;
  email: string;
  role: string;
  joinedAt: string;
  phone: string;
  department: string;
  title: string;
  employeeCode: string;
  location: string;
  managerName: string;
  emergencyContact: string;
  notes: string;
}

export interface SubscriptionRow {
  id: number;
  teamId: number;
  userId: number;
  userName: string;
  name: string;
  vendor: string;
  costPaise: number;
  currency: string;
  billingCycle: (typeof BILLING_CYCLES)[number];
  renewalOn: string;
  status: (typeof SUBSCRIPTION_STATUSES)[number];
  notes: string;
}

function requireOwner(member: Member) {
  requirePermission(member, 'employees.view');
}

export function ensureProfiles(teamId: number) {
  const missing = db
    .prepare(
      `SELECT u.id, m.role FROM team_members m JOIN users u ON u.id = m.user_id
       WHERE m.team_id = ? AND u.id NOT IN (SELECT user_id FROM employee_profiles)`,
    )
    .all(teamId) as { id: number; role: string }[];
  const insert = db.prepare(
    `INSERT INTO employee_profiles (user_id, department, title, employee_code, location, manager_name)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const row of missing) {
    insert.run(row.id, 'General', row.role === 'owner' ? 'Owner' : row.role === 'admin' ? 'Admin' : 'Team member', `EMP-${row.id}`, 'India', '');
  }
}

export function ensureDemoSubscriptions(teamId: number) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM subscriptions WHERE team_id = ?').get(teamId) as { n: number };
  if (count.n > 0) return;
  const members = db
    .prepare(`SELECT u.id, u.name FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ? ORDER BY u.id`)
    .all(teamId) as { id: number; name: string }[];
  if (!members.length) return;
  const insert = db.prepare(
    `INSERT INTO subscriptions (team_id, user_id, name, vendor, cost_paise, currency, billing_cycle, renewal_on, status, notes)
     VALUES (?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?)`,
  );
  const pick = (i: number) => members[Math.min(i, members.length - 1)].id;
  insert.run(teamId, pick(1), 'GitHub Team', 'GitHub', 450_00, 'monthly', '2026-12-28', 'active', 'Engineering seats');
  insert.run(teamId, pick(2), 'Figma Professional', 'Figma', 1249_00, 'monthly', '2026-12-22', 'active', 'Design seat');
  insert.run(teamId, pick(2), 'Adobe Creative Cloud', 'Adobe', 4299_00, 'monthly', '2026-12-30', 'unused', 'No recent design claims');
  insert.run(teamId, pick(3), 'Notion Plus', 'Notion', 1682_40, 'monthly', '2026-12-25', 'active', 'Workspace plan');
  insert.run(teamId, pick(0), 'Slack Pro', 'Slack', 7200_00, 'yearly', '2027-03-01', 'active', 'Company chat');
}

function memberInTeam(teamId: number, userId: number) {
  return db
    .prepare(
      `SELECT u.id AS userId, u.name, u.email, m.role, m.joined_at AS joinedAt
       FROM team_members m JOIN users u ON u.id = m.user_id
       WHERE m.team_id = ? AND u.id = ?`,
    )
    .get(teamId, userId) as { userId: number; name: string; email: string; role: string; joinedAt: string } | undefined;
}

export function listEmployees(member: Member) {
  requireOwner(member);
  ensureProfiles(member.teamId);
  ensureDemoSubscriptions(member.teamId);
  const rows = db
    .prepare(
      `SELECT u.id AS userId, u.name, u.email, m.role, m.joined_at AS joinedAt,
              p.phone, p.department, p.title, p.employee_code AS employeeCode, p.location,
              p.manager_name AS managerName, p.emergency_contact AS emergencyContact, p.notes,
              COALESCE(w.balance_paise, 0) AS walletPaise,
              (SELECT COUNT(*) FROM expenses e WHERE e.user_id = u.id AND e.status = 'submitted') AS pendingCount,
              (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.user_id = u.id AND e.status = 'submitted') AS pendingPaise,
              (SELECT COALESCE(SUM(e.amount_paise), 0) FROM expenses e WHERE e.user_id = u.id AND e.status IN ('approved', 'reimbursed')) AS spentPaise,
              (SELECT COUNT(*) FROM subscriptions s WHERE s.user_id = u.id AND s.status != 'cancelled') AS subscriptionCount
       FROM team_members m
       JOIN users u ON u.id = m.user_id
       JOIN employee_profiles p ON p.user_id = u.id
       LEFT JOIN wallets w ON w.user_id = u.id
       WHERE m.team_id = ?
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name`,
    )
    .all(member.teamId);
  return rows;
}

function expenseRows(teamId: number, userId: number) {
  return db
    .prepare(
      `SELECT id, amount_paise AS amountPaise, category, merchant, description, spent_on AS spentOn, status,
              submitted_at AS submittedAt, decided_at AS decidedAt, decision_note AS decisionNote, reimbursed_at AS reimbursedAt
       FROM expenses WHERE team_id = ? AND user_id = ? ORDER BY spent_on DESC, id DESC`,
    )
    .all(teamId, userId) as {
    id: number;
    amountPaise: number;
    category: string;
    merchant: string;
    description: string;
    spentOn: string;
    status: string;
    submittedAt: string | null;
    decidedAt: string | null;
    decisionNote: string | null;
    reimbursedAt: string | null;
  }[];
}

export function listSubscriptions(member: Member, userId?: number): SubscriptionRow[] {
  requireOwner(member);
  ensureDemoSubscriptions(member.teamId);
  const sql = `
    SELECT s.id, s.team_id AS teamId, s.user_id AS userId, u.name AS userName, s.name, s.vendor,
           s.cost_paise AS costPaise, s.currency, s.billing_cycle AS billingCycle, s.renewal_on AS renewalOn,
           s.status, s.notes
    FROM subscriptions s JOIN users u ON u.id = s.user_id
    WHERE s.team_id = ? ${userId ? 'AND s.user_id = ?' : ''}
    ORDER BY s.renewal_on, u.name, s.name`;
  return (userId ? db.prepare(sql).all(member.teamId, userId) : db.prepare(sql).all(member.teamId)) as SubscriptionRow[];
}

export function spendingPatterns(teamId: number, userId: number) {
  const byCategory = db
    .prepare(
      `SELECT category, COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS totalPaise
       FROM expenses WHERE team_id = ? AND user_id = ? AND status IN ('approved', 'reimbursed')
       GROUP BY category ORDER BY totalPaise DESC`,
    )
    .all(teamId, userId) as { category: string; count: number; totalPaise: number }[];
  const months = monthsEndingAt(currentMonth(), 6);
  const monthly = months.map((month) => {
    const { first, last } = monthBounds(month);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS totalPaise
         FROM expenses WHERE team_id = ? AND user_id = ? AND status IN ('approved', 'reimbursed')
           AND spent_on BETWEEN ? AND ?`,
      )
      .get(teamId, userId, first, last) as { count: number; totalPaise: number };
    return { month, ...row };
  });
  const merchants = db
    .prepare(
      `SELECT merchant, COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS totalPaise
       FROM expenses WHERE team_id = ? AND user_id = ? AND status IN ('approved', 'reimbursed')
       GROUP BY merchant ORDER BY totalPaise DESC LIMIT 5`,
    )
    .all(teamId, userId) as { merchant: string; count: number; totalPaise: number }[];
  return { byCategory, monthly, merchants };
}

export function employeeCalendar(member: Member, userId: number, month: string) {
  requireOwner(member);
  const person = memberInTeam(member.teamId, userId);
  if (!person) throw notFound('Employee');
  const { first, last } = monthBounds(month);
  const expenses = db
    .prepare(
      `SELECT id, merchant, category, amount_paise AS amountPaise, status, spent_on AS date
       FROM expenses WHERE team_id = ? AND user_id = ? AND spent_on BETWEEN ? AND ? ORDER BY spent_on, id`,
    )
    .all(member.teamId, userId, first, last);
  const reimbursements = db
    .prepare(
      `SELECT id, merchant, amount_paise AS amountPaise, substr(reimbursed_at, 1, 10) AS date
       FROM expenses WHERE team_id = ? AND user_id = ? AND reimbursed_at IS NOT NULL
         AND substr(reimbursed_at, 1, 10) BETWEEN ? AND ?`,
    )
    .all(member.teamId, userId, first, last);
  const recurring = db
    .prepare(
      `SELECT id, merchant, amount, currency, next_run_on AS date, active
       FROM recurring_expenses WHERE team_id = ? AND user_id = ? AND next_run_on BETWEEN ? AND ?`,
    )
    .all(member.teamId, userId, first, last);
  const subscriptions = db
    .prepare(
      `SELECT id, name, vendor, cost_paise AS costPaise, renewal_on AS date, status
       FROM subscriptions WHERE team_id = ? AND user_id = ? AND renewal_on BETWEEN ? AND ?`,
    )
    .all(member.teamId, userId, first, last);
  return { month, first, last, expenses, reimbursements, recurring, subscriptions };
}

export function getEmployeeDetail(member: Member, userId: number) {
  requireOwner(member);
  ensureProfiles(member.teamId);
  ensureDemoSubscriptions(member.teamId);
  const person = memberInTeam(member.teamId, userId);
  if (!person) throw notFound('Employee');
  const profile = db
    .prepare(
      `SELECT phone, department, title, employee_code AS employeeCode, location,
              manager_name AS managerName, emergency_contact AS emergencyContact, notes
       FROM employee_profiles WHERE user_id = ?`,
    )
    .get(userId) as Omit<EmployeeProfile, 'userId' | 'name' | 'email' | 'role' | 'joinedAt'>;
  const expenses = expenseRows(member.teamId, userId);
  const wallet = db.prepare('SELECT balance_paise AS balancePaise FROM wallets WHERE user_id = ?').get(userId) as { balancePaise: number } | undefined;
  const budgets = db
    .prepare(
      `SELECT category, amount_paise AS amountPaise FROM budgets WHERE team_id = ? AND (user_id = ? OR user_id IS NULL) ORDER BY user_id IS NULL, category`,
    )
    .all(member.teamId, userId);
  const recurring = db
    .prepare(`SELECT id, merchant, amount, currency, category, next_run_on AS nextRunOn, active FROM recurring_expenses WHERE team_id = ? AND user_id = ?`)
    .all(member.teamId, userId);
  const ledger = db
    .prepare(
      `SELECT id, amount_paise AS amountPaise, kind, memo, created_at AS createdAt
       FROM ledger_entries WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
    )
    .all(userId);
  const counts = {
    draft: expenses.filter((e) => e.status === 'draft').length,
    pending: expenses.filter((e) => e.status === 'submitted').length,
    approved: expenses.filter((e) => e.status === 'approved').length,
    rejected: expenses.filter((e) => e.status === 'rejected').length,
    reimbursed: expenses.filter((e) => e.status === 'reimbursed').length,
  };
  return {
    profile: { ...person, ...profile },
    walletPaise: wallet?.balancePaise ?? 0,
    counts,
    expenses,
    pending: expenses.filter((e) => e.status === 'submitted'),
    approved: expenses.filter((e) => e.status === 'approved'),
    rejected: expenses.filter((e) => e.status === 'rejected'),
    reimbursed: expenses.filter((e) => e.status === 'reimbursed'),
    patterns: spendingPatterns(member.teamId, userId),
    subscriptions: listSubscriptions(member, userId),
    budgets,
    recurring,
    ledger,
  };
}

const profileSchema = v.object({
  phone: v.string({ max: 30 }).optional(),
  department: v.string({ max: 80 }).optional(),
  title: v.string({ max: 80 }).optional(),
  employeeCode: v.string({ max: 40 }).optional(),
  location: v.string({ max: 80 }).optional(),
  managerName: v.string({ max: 80 }).optional(),
  emergencyContact: v.string({ max: 120 }).optional(),
  notes: v.string({ max: 500 }).optional(),
});

export function updateProfile(member: Member, userId: number, raw: unknown) {
  requireOwner(member);
  if (!memberInTeam(member.teamId, userId)) throw notFound('Employee');
  ensureProfiles(member.teamId);
  const input = parse(profileSchema, raw);
  db.prepare(
    `UPDATE employee_profiles
     SET phone = COALESCE(?, phone), department = COALESCE(?, department), title = COALESCE(?, title),
         employee_code = COALESCE(?, employee_code), location = COALESCE(?, location),
         manager_name = COALESCE(?, manager_name), emergency_contact = COALESCE(?, emergency_contact),
         notes = COALESCE(?, notes), updated_at = ?
     WHERE user_id = ?`,
  ).run(
    input.phone ?? null,
    input.department ?? null,
    input.title ?? null,
    input.employeeCode ?? null,
    input.location ?? null,
    input.managerName ?? null,
    input.emergencyContact ?? null,
    input.notes ?? null,
    nowIso(),
    userId,
  );
  audit(member, 'employee.profile.update', 'user', userId, input);
  return getEmployeeDetail(member, userId);
}

const subscriptionSchema = v.object({
  userId: v.number({ positive: true }),
  name: v.string({ min: 1, max: 80 }),
  vendor: v.string({ min: 1, max: 80 }),
  cost: v.number({ positive: true, max: 5_00_000 }),
  currency: v.oneOf(CURRENCIES).optional(),
  billingCycle: v.oneOf(BILLING_CYCLES),
  renewalOn: v.date(),
  status: v.oneOf(SUBSCRIPTION_STATUSES).optional(),
  notes: v.string({ max: 300 }).optional(),
});

export function createSubscription(member: Member, raw: unknown) {
  requirePermission(member, 'subscription.manage');
  const input = parse(subscriptionSchema, raw);
  if (!memberInTeam(member.teamId, input.userId)) throw notFound('Employee');
  const id = Number(
    db
      .prepare(
        `INSERT INTO subscriptions (team_id, user_id, name, vendor, cost_paise, currency, billing_cycle, renewal_on, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        member.teamId,
        input.userId,
        input.name,
        input.vendor,
        toPaise(input.cost),
        input.currency ?? 'INR',
        input.billingCycle,
        input.renewalOn,
        input.status ?? 'active',
        input.notes ?? '',
      ).lastInsertRowid,
  );
  audit(member, 'subscription.create', 'subscription', id, { userId: input.userId, name: input.name });
  return listSubscriptions(member).find((s) => s.id === id);
}

export function updateSubscription(member: Member, id: number, raw: unknown) {
  requirePermission(member, 'subscription.manage');
  const current = db.prepare('SELECT * FROM subscriptions WHERE id = ? AND team_id = ?').get(id, member.teamId) as { id: number } | undefined;
  if (!current) throw notFound('Subscription');
  const input = parse(
    v.object({
      status: v.oneOf(SUBSCRIPTION_STATUSES).optional(),
      renewalOn: v.date().optional(),
      notes: v.string({ max: 300 }).optional(),
      cost: v.number({ positive: true, max: 5_00_000 }).optional(),
    }),
    raw,
  );
  db.prepare(
    `UPDATE subscriptions SET status = COALESCE(?, status), renewal_on = COALESCE(?, renewal_on),
     notes = COALESCE(?, notes), cost_paise = COALESCE(?, cost_paise) WHERE id = ?`,
  ).run(input.status ?? null, input.renewalOn ?? null, input.notes ?? null, input.cost !== undefined ? toPaise(input.cost) : null, id);
  audit(member, 'subscription.update', 'subscription', id, input);
  return listSubscriptions(member).find((s) => s.id === id);
}

export function unnecessarySubscriptions(member: Member) {
  return listSubscriptions(member).filter((s) => s.status === 'unused');
}

export function formatClaim(e: { id: number; merchant: string; amountPaise: number; spentOn: string; status: string; category: string }) {
  return `#${e.id} ${e.merchant} · ${e.category} · ${formatINR(e.amountPaise)} on ${e.spentOn} (${e.status})`;
}

export { CATEGORIES };
