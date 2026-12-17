import { db } from '../db';
import { can } from '../auth/permissions';
import type { Member } from '../auth/session';
import { badRequest } from '../core/errors';
import { monthBounds, monthsEndingAt } from '../core/time';

/** Reports count money the company has committed to: approved or paid. */
const COUNTED = `e.status IN ('approved', 'reimbursed')`;

export interface CategoryTotal {
  category: string;
  totalPaise: number;
  count: number;
}

const byCategoryStmt = db.prepare(`
  SELECT e.category, SUM(e.amount_paise) AS totalPaise, COUNT(*) AS count
  FROM expenses e
  WHERE e.team_id = @teamId AND ${COUNTED}
    AND e.spent_on BETWEEN @first AND @last
    AND (@userId IS NULL OR e.user_id = @userId)
  GROUP BY e.category
  ORDER BY totalPaise DESC
`);

const pendingStmt = db.prepare(`
  SELECT COUNT(*) AS count, COALESCE(SUM(e.amount_paise), 0) AS totalPaise
  FROM expenses e
  WHERE e.team_id = @teamId AND e.status = 'submitted'
    AND e.spent_on BETWEEN @first AND @last
    AND (@userId IS NULL OR e.user_id = @userId)
`);

function scopeUser(member: Member): number | null {
  return can(member, 'expense.view_team') ? null : member.userId;
}

/** Spend for one month by category, plus claims still awaiting approval. */
export function monthlySummary(member: Member, month: string) {
  const { first, last } = monthBounds(month);
  const params = { teamId: member.teamId, first, last, userId: scopeUser(member) };
  const byCategory = byCategoryStmt.all(params) as CategoryTotal[];
  return {
    month,
    scope: params.userId === null ? 'team' : 'me',
    totalPaise: byCategory.reduce((s, r) => s + r.totalPaise, 0),
    count: byCategory.reduce((s, r) => s + r.count, 0),
    byCategory,
    pending: pendingStmt.get(params) as { count: number; totalPaise: number },
  };
}

const topCategoriesStmt = db.prepare(`
  SELECT e.category,
         printf('%.2f', SUM(e.amount_paise) / 100.0) AS total,
         COUNT(*) AS count,
         COUNT(DISTINCT e.user_id) AS people
  FROM expenses e
  WHERE e.team_id = @teamId AND ${COUNTED}
    AND e.spent_on BETWEEN @from AND @to
    AND (@userId IS NULL OR e.user_id = @userId)
  GROUP BY e.category
  ORDER BY SUM(e.amount_paise) DESC, e.category ASC
  LIMIT @limit
`);

/** Biggest categories over a date range, formatted for display and CSV. */
export function topCategories(member: Member, from: string, to: string, limit = 5) {
  if (from > to) throw badRequest('from must be on or before to');
  return topCategoriesStmt.all({ teamId: member.teamId, from, to, limit, userId: scopeUser(member) }) as {
    category: string;
    total: string;
    count: number;
    people: number;
  }[];
}

const byMemberStmt = db.prepare(`
  SELECT u.id AS userId, u.name, COUNT(e.id) AS count, COALESCE(SUM(e.amount_paise), 0) AS totalPaise
  FROM users u
  LEFT JOIN expenses e ON e.user_id = u.id AND e.team_id = @teamId AND ${COUNTED}
    AND e.spent_on BETWEEN @first AND @last
  WHERE EXISTS (
    SELECT 1 FROM team_members m WHERE m.team_id = @teamId AND m.user_id = u.id
  ) OR e.id IS NOT NULL
  GROUP BY u.id
  ORDER BY totalPaise DESC, u.name ASC
`);

export function memberBreakdown(member: Member, month: string) {
  if (!can(member, 'expense.view_team')) return [];
  const { first, last } = monthBounds(month);
  return byMemberStmt.all({ teamId: member.teamId, first, last }) as {
    userId: number;
    name: string;
    count: number;
    totalPaise: number;
  }[];
}

const trendStmt = db.prepare(`
  SELECT substr(e.spent_on, 1, 7) AS month, SUM(e.amount_paise) AS totalPaise, COUNT(*) AS count
  FROM expenses e
  WHERE e.team_id = @teamId AND ${COUNTED}
    AND e.spent_on BETWEEN @first AND @last
    AND (@userId IS NULL OR e.user_id = @userId)
  GROUP BY month
`);

const yearOverYearStmt = db.prepare(`
  /* year-over-year category aggregation */
  SELECT e.category AS category,
    COALESCE(SUM(CASE WHEN e.spent_on BETWEEN @currentFirst AND @currentLast THEN e.amount_paise ELSE 0 END), 0) AS currentPaise,
    COALESCE(SUM(CASE WHEN e.spent_on BETWEEN @previousFirst AND @previousLast THEN e.amount_paise ELSE 0 END), 0) AS previousPaise
  FROM expenses e
  WHERE e.team_id = @teamId AND ${COUNTED}
    AND (e.spent_on BETWEEN @previousFirst AND @previousLast
      OR e.spent_on BETWEEN @currentFirst AND @currentLast)
    AND (@userId IS NULL OR e.user_id = @userId)
  GROUP BY e.category
  ORDER BY currentPaise DESC, e.category ASC
`);

export type YearOverYearPercentage = number | 'new';

export interface YearOverYearCategory {
  category: string;
  previousPaise: number;
  currentPaise: number;
  changePaise: number;
  percentageChange: YearOverYearPercentage;
}

function comparisonPercentage(currentPaise: number, previousPaise: number): YearOverYearPercentage {
  if (previousPaise === 0) return currentPaise === 0 ? 0 : 'new';
  return Math.round(((currentPaise - previousPaise) / previousPaise) * 10_000) / 100;
}

/** Compare this calendar month with the same month one year earlier. */
export function yearOverYear(member: Member, month: string) {
  const [year, monthNumber] = month.split('-');
  const previousMonth = `${String(Number(year) - 1).padStart(4, '0')}-${monthNumber}`;
  const currentBounds = monthBounds(month);
  const previousBounds = monthBounds(previousMonth);
  const rows = yearOverYearStmt.all({
    teamId: member.teamId,
    userId: scopeUser(member),
    currentFirst: currentBounds.first,
    currentLast: currentBounds.last,
    previousFirst: previousBounds.first,
    previousLast: previousBounds.last,
  }) as { category: string; currentPaise: number; previousPaise: number }[];

  const categories: YearOverYearCategory[] = rows.map((row) => {
    const changePaise = row.currentPaise - row.previousPaise;
    const percentageChange = comparisonPercentage(row.currentPaise, row.previousPaise);
    return { ...row, changePaise, percentageChange };
  });
  const currentPaise = categories.reduce((sum, row) => sum + row.currentPaise, 0);
  const previousPaise = categories.reduce((sum, row) => sum + row.previousPaise, 0);
  const changePaise = currentPaise - previousPaise;
  const totalPercentageChange = comparisonPercentage(currentPaise, previousPaise);

  return {
    month,
    previousMonth,
    categories,
    total: { previousPaise, currentPaise, changePaise, percentageChange: totalPercentageChange },
  };
}

/** Month-by-month totals for the `count` months ending at `month`. */
export function trend(member: Member, month: string, count = 6) {
  const months = monthsEndingAt(month, count);
  const rows = trendStmt.all({
    teamId: member.teamId,
    first: monthBounds(months[0]).first,
    last: monthBounds(month).last,
    userId: scopeUser(member),
  }) as { month: string; totalPaise: number; count: number }[];
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  return months.map((m) => byMonth.get(m) ?? { month: m, totalPaise: 0, count: 0 });
}
