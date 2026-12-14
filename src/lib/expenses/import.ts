import { audit } from '../audit/log';
import { requirePermission } from '../auth/permissions';
import type { Member } from '../auth/session';
import { CATEGORIES, type Category } from '../core/constants';
import { badRequest } from '../core/errors';
import { toPaise } from '../core/money';
import { db, nowIso } from '../db';
import { findUserByEmail } from '../wallet/repo';
import { insertExpense, recordCreated, recordTransition } from './repo';

/** Columns we expect in the corporate card statement export. */
const REQUIRED = ['date', 'employee_email', 'merchant', 'amount', 'category'] as const;

export interface ImportResult {
  imported: number;
  skipped: { row: number; reason: string }[];
}

const MAX_ROWS = 2000;

/**
 * Imports a corporate card statement (CSV) as submitted claims, one per row,
 * on behalf of the employee who made each charge.
 */
export function importExpensesCsv(actor: Member, csv: string): ImportResult {
  requirePermission(actor, 'expense.approve');

  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) throw badRequest('The file has no rows');
  if (lines.length - 1 > MAX_ROWS) throw badRequest(`At most ${MAX_ROWS} rows per import`);

  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(REQUIRED.map((name) => [name, header.indexOf(name)])) as Record<(typeof REQUIRED)[number], number>;
  const missing = REQUIRED.filter((name) => col[name] === -1);
  if (missing.length) throw badRequest(`Missing columns: ${missing.join(', ')}`);

  const result: ImportResult = { imported: 0, skipped: [] };

  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(',').map((c) => c.trim());
    if (cells.every((c) => c === '')) continue;

    const user = findUserByEmail(cells[col.employee_email]);
    if (!user) {
      result.skipped.push({ row: i + 1, reason: `Unknown employee ${cells[col.employee_email]}` });
      continue;
    }

    const category = cells[col.category] as Category;
    if (!CATEGORIES.includes(category)) {
      result.skipped.push({ row: i + 1, reason: `Unknown category ${cells[col.category]}` });
      continue;
    }

    const amount = Number(cells[col.amount]);
    if (!Number.isFinite(amount) || amount <= 0) {
      result.skipped.push({ row: i + 1, reason: 'Invalid amount' });
      continue;
    }

    // Card exports use the bank's date format, e.g. 05/12/2026.
    const spentOn = new Date(cells[col.date]).toISOString().slice(0, 10);

    const id = insertExpense({
      teamId: actor.teamId,
      userId: user.id,
      amountPaise: toPaise(amount),
      originalAmount: amount,
      currency: 'INR',
      fxRate: 1,
      category,
      merchant: cells[col.merchant],
      description: 'Imported from card statement',
      spentOn,
      source: 'import',
    });
    recordCreated(id, actor.userId);
    recordTransition({ id, status: 'draft' }, 'submitted', actor.userId, 'Imported');
    result.imported++;
  }

  audit(actor, 'expense.import', 'expense', null, { imported: result.imported, skipped: result.skipped.length, at: nowIso() });
  return result;
}

/** Rows imported so far, for the import history screen. */
export function importHistory(teamId: number) {
  return db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS rows, SUM(amount_paise) AS totalPaise
       FROM expenses WHERE team_id = ? AND source = 'import' GROUP BY day ORDER BY day DESC LIMIT 30`,
    )
    .all(teamId);
}
