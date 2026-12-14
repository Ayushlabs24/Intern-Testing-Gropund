import { conflict } from '../core/errors';
import type { ExpenseStatus } from './types';

/**
 *   draft ──submit──▶ submitted ──approve──▶ approved ──reimburse──▶ reimbursed
 *     ▲                  │                      │
 *     └──── edit ◀── rejected ◀───reject────────┘
 */
const TRANSITIONS: Record<ExpenseStatus, readonly ExpenseStatus[]> = {
  draft: ['submitted'],
  submitted: ['approved', 'rejected'],
  approved: ['reimbursed', 'rejected'],
  rejected: ['draft', 'submitted'],
  reimbursed: [],
};

export function canTransition(from: ExpenseStatus, to: ExpenseStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: ExpenseStatus, to: ExpenseStatus): void {
  if (!canTransition(from, to)) {
    throw conflict(`An expense that is ${from} cannot be moved to ${to}`);
  }
}

export const STATUS_LABEL: Record<ExpenseStatus, string> = {
  draft: 'Draft',
  submitted: 'Awaiting approval',
  approved: 'Approved',
  rejected: 'Rejected',
  reimbursed: 'Reimbursed',
};
