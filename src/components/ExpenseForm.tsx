'use client';

import { useState, type FormEvent } from 'react';
import { ErrorBox } from './ui';
import { CATEGORIES, CURRENCIES } from '@/lib/core/constants';
import { todayLocal } from '@/lib/client/format';
import type { Expense } from '@/lib/expenses/types';

export interface ExpenseFormValues {
  amount: number;
  currency: string;
  category: string;
  merchant: string;
  description: string;
  spentOn: string;
  submit?: boolean;
}

export default function ExpenseForm({
  initial,
  onSave,
  onCancel,
  allowSubmit = true,
}: {
  initial?: Partial<Expense>;
  onSave: (values: ExpenseFormValues) => Promise<void>;
  onCancel?: () => void;
  allowSubmit?: boolean;
}) {
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const form = new FormData(e.currentTarget);
    setSaving(true);
    setError(null);
    try {
      await onSave({
        amount: Number(form.get('amount')),
        currency: String(form.get('currency')),
        category: String(form.get('category')),
        merchant: String(form.get('merchant')),
        description: String(form.get('description') ?? ''),
        spentOn: String(form.get('spentOn')),
        submit: submitter?.value === 'submit',
      });
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="form-grid" onSubmit={handleSubmit}>
      <label>
        Amount
        <input name="amount" type="number" step="0.01" min="0.01" required defaultValue={initial?.original_amount} />
      </label>
      <label>
        Currency
        <select name="currency" defaultValue={initial?.currency ?? 'INR'}>
          {CURRENCIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        Merchant
        <input name="merchant" required maxLength={120} defaultValue={initial?.merchant} placeholder="e.g. Uber, Taj Hotels" />
      </label>
      <label>
        Category
        <select name="category" defaultValue={initial?.category ?? 'Food'}>
          {CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        Date of spend
        <input name="spentOn" type="date" required defaultValue={initial?.spent_on ?? todayLocal()} max={todayLocal()} />
      </label>
      <span />
      <label className="full">
        Description
        <textarea name="description" maxLength={500} defaultValue={initial?.description} placeholder="What was it for?" />
      </label>
      <div className="full">
        <ErrorBox error={error} />
      </div>
      <div className="full row">
        <button type="submit" value="save" className={allowSubmit ? 'secondary' : ''} disabled={saving}>
          {initial?.id ? 'Save changes' : 'Save draft'}
        </button>
        {allowSubmit && (
          <button type="submit" value="submit" disabled={saving}>
            Save &amp; submit
          </button>
        )}
        {onCancel && (
          <button type="button" className="ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
