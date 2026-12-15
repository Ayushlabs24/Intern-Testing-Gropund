import type { Category } from '../core/constants';
import { formatINR } from '../core/money';
import { addDays, todayIn } from '../core/time';
import type { Expense } from './types';

/** Maximum a single claim may be, per category (paise). */
export const CATEGORY_LIMITS: Partial<Record<Category, number>> = {
  Food: 5_000_00,
  Travel: 75_000_00,
  Lodging: 40_000_00,
  Office: 50_000_00,
  Software: 1_00_000_00,
  Utilities: 15_000_00,
  Training: 60_000_00,
};

/** Claims must be submitted within this many days of the spend. */
export const SUBMISSION_WINDOW_DAYS = 90;

/**
 * Claims may be edited only as drafts or after rejection. Once submitted (or
 * approved), corrections go through rejection and resubmission — never by
 * silently changing the amount the manager already saw.
 */
export function isEditable(expense: Pick<Expense, 'status'>): boolean {
  return expense.status === 'draft' || expense.status === 'rejected';
}

/** Problems that block submitting this claim. Empty means it can be submitted. */
export function submissionProblems(
  expense: Pick<Expense, 'amount_paise' | 'category' | 'spent_on' | 'merchant'>,
  today = todayIn(),
): string[] {
  const problems: string[] = [];

  const limit = CATEGORY_LIMITS[expense.category];
  if (limit !== undefined && expense.amount_paise > limit) {
    problems.push(`${expense.category} claims are limited to ${formatINR(limit)} each`);
  }
  if (expense.spent_on > today) {
    problems.push('The spend date is in the future');
  }
  if (expense.spent_on < addDays(today, -SUBMISSION_WINDOW_DAYS)) {
    problems.push(`Claims must be submitted within ${SUBMISSION_WINDOW_DAYS} days of the spend`);
  }
  if (!expense.merchant.trim()) {
    problems.push('Merchant is required');
  }
  return problems;
}
