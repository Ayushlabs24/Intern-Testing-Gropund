import { can } from '../auth/permissions';
import type { Member } from '../auth/session';
import { listBudgets, type BudgetWithSpend } from '../budgets/service';
import { formatINR } from '../core/money';
import { addMonthsToMonth, currentMonth, monthBounds, todayIn } from '../core/time';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db';
import { memberBreakdown, monthlySummary, trend } from '../reports/service';
import { getBalance, statement } from '../wallet/service';

export interface AssistantSection {
  id: string;
  title: string;
  text: string;
}

export interface DepartmentSpend {
  department: string;
  totalPaise: number;
  count: number;
  people: string[];
}

export interface SubscriptionBrief {
  userName: string;
  name: string;
  vendor: string;
  costPaise: number;
  billingCycle: string;
  renewalOn: string;
  status: string;
  notes: string;
}

export interface RecurringBrief {
  userName: string;
  merchant: string;
  amount: number;
  currency: string;
  nextRunOn: string;
}

export interface ClaimStatus {
  status: string;
  count: number;
  totalPaise: number;
}

export interface UnusualItem {
  label: string;
  detail: string;
}

export interface ClaimBrief {
  id: number;
  userName: string;
  merchant: string;
  category: string;
  amountPaise: number;
  status: string;
  spentOn: string;
  description: string;
}

export interface FinanceSnapshot {
  role: Member['role'];
  scope: 'me' | 'team';
  month: string;
  previousMonth: string;
  name: string;
  spendPaise: number;
  spendCount: number;
  previousSpendPaise: number;
  pendingCount: number;
  pendingPaise: number;
  topCategory: { category: string; totalPaise: number } | null;
  categories: { category: string; totalPaise: number; count: number }[];
  previousCategories: { category: string; totalPaise: number; count: number }[];
  trend: { month: string; totalPaise: number; count: number }[];
  statuses: ClaimStatus[];
  budgets: BudgetWithSpend[];
  walletPaise: number;
  cashFlow: { opening: number; credits: number; debits: number; closing: number };
  members: { userId: number; name: string; count: number; totalPaise: number }[];
  departments: DepartmentSpend[];
  subscriptions: SubscriptionBrief[];
  recurring: RecurringBrief[];
  unusual: UnusualItem[];
  claims: ClaimBrief[];
  forecastPaise: number;
  upcomingPaise: number;
  sections: AssistantSection[];
}

const inr = (paise: number) => formatINR(paise);

function teamView(member: Member) {
  return can(member, 'expense.view_team');
}

function spendUserId(member: Member): number | null {
  return teamView(member) ? null : member.userId;
}

function claimStatuses(member: Member, month: string): ClaimStatus[] {
  const { first, last } = monthBounds(month);
  return db
    .prepare(
      `SELECT status, COUNT(*) AS count, COALESCE(SUM(amount_paise), 0) AS totalPaise
       FROM expenses
       WHERE team_id = ? AND spent_on BETWEEN ? AND ?
         AND (? IS NULL OR user_id = ?)
       GROUP BY status`,
    )
    .all(member.teamId, first, last, spendUserId(member), spendUserId(member)) as ClaimStatus[];
}

function departmentSpend(teamId: number, month: string): DepartmentSpend[] {
  const { first, last } = monthBounds(month);
  const rows = db
    .prepare(
      `SELECT COALESCE(NULLIF(p.department, ''), 'Unassigned') AS department,
              u.name AS person,
              COALESCE(SUM(e.amount_paise), 0) AS totalPaise,
              COUNT(e.id) AS count
       FROM team_members m
       JOIN users u ON u.id = m.user_id
       LEFT JOIN employee_profiles p ON p.user_id = u.id
       LEFT JOIN expenses e ON e.user_id = u.id AND e.team_id = m.team_id
         AND e.status IN ('approved', 'reimbursed') AND e.spent_on BETWEEN ? AND ?
       WHERE m.team_id = ?
       GROUP BY department, u.id
       ORDER BY department, totalPaise DESC`,
    )
    .all(first, last, teamId) as { department: string; person: string; totalPaise: number; count: number }[];

  const map = new Map<string, DepartmentSpend>();
  for (const row of rows) {
    const current = map.get(row.department) ?? { department: row.department, totalPaise: 0, count: 0, people: [] };
    current.totalPaise += row.totalPaise;
    current.count += row.count;
    current.people.push(row.person);
    map.set(row.department, current);
  }
  return [...map.values()].sort((a, b) => b.totalPaise - a.totalPaise);
}

function teamSubscriptions(teamId: number): SubscriptionBrief[] {
  return db
    .prepare(
      `SELECT u.name AS userName, s.name, s.vendor, s.cost_paise AS costPaise, s.billing_cycle AS billingCycle,
              s.renewal_on AS renewalOn, s.status, s.notes
       FROM subscriptions s JOIN users u ON u.id = s.user_id
       WHERE s.team_id = ? AND s.status != 'cancelled'
       ORDER BY s.renewal_on, u.name`,
    )
    .all(teamId) as SubscriptionBrief[];
}

function recurringFor(member: Member): RecurringBrief[] {
  return db
    .prepare(
      `SELECT u.name AS userName, r.merchant, r.amount, r.currency, r.next_run_on AS nextRunOn
       FROM recurring_expenses r JOIN users u ON u.id = r.user_id
       WHERE r.team_id = ? AND r.active = 1 AND (? IS NULL OR r.user_id = ?)
       ORDER BY r.next_run_on`,
    )
    .all(member.teamId, spendUserId(member), spendUserId(member)) as RecurringBrief[];
}

function teamCashFlow(teamId: number, month: string) {
  const { first } = monthBounds(month);
  const fromIso = `${first}T00:00:00.000Z`;
  const toIso = `${monthBounds(addMonthsToMonth(month, 1)).first}T00:00:00.000Z`;
  const row = db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN l.amount_paise > 0 THEN l.amount_paise ELSE 0 END), 0) AS credits,
         COALESCE(SUM(CASE WHEN l.amount_paise < 0 THEN -l.amount_paise ELSE 0 END), 0) AS debits
       FROM ledger_entries l
       JOIN team_members m ON m.user_id = l.user_id
       WHERE m.team_id = ? AND l.created_at >= ? AND l.created_at < ?`,
    )
    .get(teamId, fromIso, toIso) as { credits: number; debits: number };
  const closing = db
    .prepare(
      `SELECT COALESCE(SUM(w.balance_paise), 0) AS total
       FROM wallets w JOIN team_members m ON m.user_id = w.user_id
       WHERE m.team_id = ?`,
    )
    .get(teamId) as { total: number };
  return { opening: closing.total - row.credits + row.debits, credits: row.credits, debits: row.debits, closing: closing.total };
}

function unusualSpend(member: Member, month: string, current: number, previous: number, categories: { category: string; totalPaise: number }[], prevCategories: { category: string; totalPaise: number }[]): UnusualItem[] {
  const items: UnusualItem[] = [];
  if (previous > 0 && current > previous * 1.4) {
    items.push({
      label: 'Month-on-month spike',
      detail: `Spend rose from ${inr(previous)} last month to ${inr(current)} this month, more than 40% higher.`,
    });
  }
  const prevMap = new Map(prevCategories.map((c) => [c.category, c.totalPaise]));
  for (const cat of categories) {
    const before = prevMap.get(cat.category) ?? 0;
    if (before > 0 && cat.totalPaise > before * 1.6 && cat.totalPaise - before >= 2000_00) {
      items.push({
        label: `${cat.category} jump`,
        detail: `${cat.category} spend is ${inr(cat.totalPaise)} this month versus ${inr(before)} last month.`,
      });
    }
  }
  const { first, last } = monthBounds(month);
  const outliers = db
    .prepare(
      `SELECT e.id, e.merchant, e.category, e.amount_paise AS amountPaise, u.name AS userName,
              (SELECT AVG(amount_paise) FROM expenses x WHERE x.user_id = e.user_id AND x.status IN ('approved', 'reimbursed')) AS avgPaise
       FROM expenses e JOIN users u ON u.id = e.user_id
       WHERE e.team_id = ? AND e.status IN ('approved', 'reimbursed') AND e.spent_on BETWEEN ? AND ?
         AND (? IS NULL OR e.user_id = ?)
       ORDER BY e.amount_paise DESC LIMIT 8`,
    )
    .all(member.teamId, first, last, spendUserId(member), spendUserId(member)) as {
    id: number;
    merchant: string;
    category: string;
    amountPaise: number;
    userName: string;
    avgPaise: number | null;
  }[];
  for (const row of outliers) {
    if (row.avgPaise && row.amountPaise > row.avgPaise * 2.2 && row.amountPaise >= 3000_00) {
      items.push({
        label: `Large claim #${row.id}`,
        detail: `${row.userName} claimed ${inr(row.amountPaise)} at ${row.merchant} (${row.category}), well above their usual ${inr(Math.round(row.avgPaise))} claim.`,
      });
    }
  }
  return items.slice(0, 6);
}

function claimsFor(member: Member, month: string): ClaimBrief[] {
  const { first, last } = monthBounds(month);
  return db
    .prepare(
      `SELECT e.id, u.name AS userName, e.merchant, e.category, e.amount_paise AS amountPaise,
              e.status, e.spent_on AS spentOn, e.description
       FROM expenses e JOIN users u ON u.id = e.user_id
       WHERE e.team_id = ? AND e.spent_on BETWEEN ? AND ?
         AND (? IS NULL OR e.user_id = ?)
       ORDER BY e.spent_on DESC, e.id DESC
       LIMIT 40`,
    )
    .all(member.teamId, first, last, spendUserId(member), spendUserId(member)) as ClaimBrief[];
}

function forecast(month: string, spentPaise: number, upcomingPaise: number) {
  const today = todayIn();
  if (today.slice(0, 7) !== month) return spentPaise + upcomingPaise;
  const day = Number(today.slice(8, 10));
  const last = Number(monthBounds(month).last.slice(8, 10));
  const runRate = day > 0 ? Math.round((spentPaise / day) * last) : spentPaise;
  return runRate + upcomingPaise;
}

function fxRate(currency: string) {
  try {
    const file = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'data', 'fx-rates.json'), 'utf8')) as { rates: Record<string, number> };
    return file.rates[currency] ?? 1;
  } catch {
    return currency === 'INR' ? 1 : 84;
  }
}

function upcomingCommitments(recurring: RecurringBrief[], subscriptions: SubscriptionBrief[], month: string) {
  const { first, last } = monthBounds(month);
  const rec = recurring.filter((r) => r.nextRunOn >= first && r.nextRunOn <= last);
  const recPaise = rec.reduce((s, r) => s + Math.round(r.amount * fxRate(r.currency) * 100), 0);
  const subPaise = subscriptions
    .filter((s) => s.status === 'active' && s.renewalOn >= first && s.renewalOn <= last)
    .reduce((s, sub) => s + sub.costPaise, 0);
  return recPaise + subPaise;
}

export function buildSnapshot(member: Member, month = currentMonth()): FinanceSnapshot {
  const previousMonth = addMonthsToMonth(month, -1);
  const current = monthlySummary(member, month);
  const previous = monthlySummary(member, previousMonth);
  const scope = current.scope;
  const budgets = listBudgets(member, month);
  const walletPaise = getBalance(member.userId);
  const cashFlow = teamView(member) ? teamCashFlow(member.teamId, month) : statement(member.userId, month);
  const members = teamView(member) ? memberBreakdown(member, month) : [];
  const departments = teamView(member) ? departmentSpend(member.teamId, month) : [];
  const subscriptions = teamView(member) ? teamSubscriptions(member.teamId) : [];
  const recurring = recurringFor(member);
  const statuses = claimStatuses(member, month);
  const unusual = unusualSpend(member, month, current.totalPaise, previous.totalPaise, current.byCategory, previous.byCategory);
  const claims = claimsFor(member, month);
  const upcomingPaise = upcomingCommitments(recurring, subscriptions, month);
  const forecastPaise = forecast(month, current.totalPaise, upcomingPaise);
  const months = trend(member, month, 6);

  const snapshot: FinanceSnapshot = {
    role: member.role,
    scope,
    month,
    previousMonth,
    name: member.name,
    spendPaise: current.totalPaise,
    spendCount: current.count,
    previousSpendPaise: previous.totalPaise,
    pendingCount: current.pending.count,
    pendingPaise: current.pending.totalPaise,
    topCategory: current.byCategory[0] ? { category: current.byCategory[0].category, totalPaise: current.byCategory[0].totalPaise } : null,
    categories: current.byCategory,
    previousCategories: previous.byCategory,
    trend: months,
    statuses,
    budgets,
    walletPaise,
    cashFlow: { opening: cashFlow.opening, credits: cashFlow.credits, debits: cashFlow.debits, closing: cashFlow.closing },
    members,
    departments,
    subscriptions,
    recurring,
    unusual,
    claims,
    forecastPaise,
    upcomingPaise,
    sections: [],
  };
  snapshot.sections = describeSnapshot(snapshot);
  return snapshot;
}

function budgetLine(b: BudgetWithSpend) {
  const who = b.user_name ? `${b.user_name}'s ${b.category}` : `Team ${b.category}`;
  return `${who} budget ${inr(b.amount_paise)}, spent ${inr(b.spentPaise)}, remaining ${inr(b.remainingPaise)} (${b.percent}%, ${b.state})`;
}

function describeSnapshot(s: FinanceSnapshot): AssistantSection[] {
  const sections: AssistantSection[] = [
    {
      id: 'spend',
      title: s.scope === 'team' ? 'Company spend' : 'Personal spend',
      text: `${s.scope === 'team' ? 'The company' : s.name} has ${inr(s.spendPaise)} approved or reimbursed spend across ${s.spendCount} claims in ${s.month}. Last month was ${inr(s.previousSpendPaise)}. Pending this month: ${s.pendingCount} claims worth ${inr(s.pendingPaise)}.`,
    },
    {
      id: 'categories',
      title: 'Category spend',
      text: [
        s.categories.map((c) => `${c.category} ${inr(c.totalPaise)} across ${c.count} claims`).join('; ') || 'No approved spend this month.',
        `Last month (${s.previousMonth}): ${s.previousCategories.map((c) => `${c.category} ${inr(c.totalPaise)} across ${c.count} claims`).join('; ') || 'no approved spend'}.`,
      ].join(' '),
    },
    {
      id: 'trend',
      title: 'Six-month trend',
      text: s.trend.map((m) => `${m.month} ${inr(m.totalPaise)}`).join('; '),
    },
    {
      id: 'status',
      title: 'Claim status',
      text: s.statuses.map((st) => `${st.status}: ${st.count} claims, ${inr(st.totalPaise)}`).join('; ') || 'No claims this month.',
    },
    {
      id: 'claims',
      title: s.scope === 'team' ? 'Company claims' : 'Personal claims',
      text: s.claims.map((c) => `#${c.id} ${c.userName} ${c.merchant} ${c.category} ${inr(c.amountPaise)} ${c.status} on ${c.spentOn}${c.description ? ` — ${c.description}` : ''}`).join('\n') || 'No claims recorded this month.',
    },
    {
      id: 'budgets',
      title: 'Budgets',
      text: s.budgets.map(budgetLine).join('\n') || 'No budgets are visible for this role.',
    },
    {
      id: 'cashflow',
      title: s.scope === 'team' ? 'Company cash flow' : 'Wallet cash flow',
      text: `Opening ${inr(s.cashFlow.opening)}, money in ${inr(s.cashFlow.credits)}, money out ${inr(s.cashFlow.debits)}, closing/current ${inr(s.cashFlow.closing)}. Personal wallet ${inr(s.walletPaise)}.`,
    },
    {
      id: 'forecast',
      title: 'Forecast',
      text: `Projected ${s.month} spend including run-rate and known upcoming items is about ${inr(s.forecastPaise)}. Known upcoming recurring and subscription amounts this month total ${inr(s.upcomingPaise)}. Recurring: ${s.recurring.map((r) => `${r.userName} ${r.merchant} ${r.amount} ${r.currency} on ${r.nextRunOn}`).join('; ') || 'none'}.`,
    },
  ];
  if (s.scope === 'team') {
    sections.push({
      id: 'people',
      title: 'Employee spend',
      text: s.members.map((m) => `${m.name} ${inr(m.totalPaise)} across ${m.count} claims`).join('; ') || 'No employee spend this month.',
    });
    sections.push({
      id: 'departments',
      title: 'Department spend',
      text: s.departments.map((d) => `${d.department}: ${inr(d.totalPaise)} across ${d.count} claims (${d.people.join(', ')})`).join('\n') || 'No department spend recorded.',
    });
    sections.push({
      id: 'subscriptions',
      title: 'Subscriptions',
      text: s.subscriptions.map((sub) => `${sub.userName}: ${sub.name} ${inr(sub.costPaise)} ${sub.billingCycle}, renews ${sub.renewalOn}, ${sub.status}. ${sub.notes}`).join('\n') || 'No subscriptions recorded.',
    });
  }
  if (s.unusual.length) {
    sections.push({ id: 'unusual', title: 'Unusual spending', text: s.unusual.map((u) => `${u.label}: ${u.detail}`).join('\n') });
  }
  return sections;
}

export function departmentBudgetView(snapshot: FinanceSnapshot, department: string) {
  const needle = department.toLowerCase();
  const dept = snapshot.departments.find((d) => d.department.toLowerCase() === needle);
  if (!dept) return null;
  const people = new Set(dept.people);
  const personal = snapshot.budgets.filter((b) => b.user_name && people.has(b.user_name));
  const remainingPersonal = personal.reduce((s, b) => s + b.remainingPaise, 0);
  const teamBudgets = snapshot.budgets.filter((b) => b.user_id === null);
  return { dept, personal, remainingPersonal, teamBudgets };
}
