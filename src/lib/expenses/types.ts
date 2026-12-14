import type { Category, Currency } from '../core/constants';

export const STATUSES = ['draft', 'submitted', 'approved', 'rejected', 'reimbursed'] as const;
export type ExpenseStatus = (typeof STATUSES)[number];

export interface Expense {
  id: number;
  team_id: number;
  user_id: number;
  user_name: string;
  amount_paise: number;
  original_amount: number;
  currency: Currency;
  fx_rate: number;
  category: Category;
  merchant: string;
  description: string;
  spent_on: string;
  status: ExpenseStatus;
  source: 'app' | 'recurring' | 'import';
  recurring_id: number | null;
  submitted_at: string | null;
  decided_by: number | null;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
  reimbursed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExpenseEvent {
  id: number;
  expense_id: number;
  actor_id: number;
  actor_name: string;
  from_status: ExpenseStatus | null;
  to_status: ExpenseStatus;
  note: string | null;
  created_at: string;
}

export interface NewExpense {
  amount: number;
  currency: Currency;
  category: Category;
  merchant: string;
  description?: string;
  spentOn: string;
  submit?: boolean;
}

export type ExpensePatch = Partial<Omit<NewExpense, 'submit'>>;

export interface ExpenseFilters {
  teamId: number;
  userId?: number;
  status?: ExpenseStatus;
  category?: Category;
  from?: string;
  to?: string;
  q?: string;
  cursor?: string;
}
