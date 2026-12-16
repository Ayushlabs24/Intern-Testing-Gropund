'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Empty, ErrorBox } from '@/components/ui';
import { api, del, patch, post } from '@/lib/client/api';
import { formatDate, todayLocal } from '@/lib/client/format';
import { CATEGORIES, CURRENCIES } from '@/lib/core/constants';

interface Recurring {
  id: number;
  amount: number;
  currency: string;
  category: string;
  merchant: string;
  description: string;
  start_on: string;
  next_run_on: string;
  end_on: string | null;
  pause_until: string | null;
  skip_next_run: number;
  active: number;
  schedule: string;
  displayStatus: string;
  nextRunDates: string[];
}

export default function RecurringPage() {
  const [items, setItems] = useState<Recurring[]>([]);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(() => {
    api<Recurring[]>('/api/recurring').then(setItems).catch(setError);
  }, []);
  useEffect(load, [load]);

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const f = new FormData(formEl);
    setError(null);
    try {
      await post('/api/recurring', {
        amount: Number(f.get('amount')),
        currency: f.get('currency'),
        category: f.get('category'),
        merchant: f.get('merchant'),
        description: f.get('description') || undefined,
        startOn: f.get('startOn'),
        endOn: f.get('endOn') || undefined,
      });
      formEl.reset();
      load();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>Recurring expenses</h1>
      </div>
      <p className="muted" style={{ marginTop: -8 }}>
        Subscriptions and other monthly costs. Ledgerly creates a draft claim on each run date for you to review and submit.
      </p>
      <ErrorBox error={error} />

      <section className="card" style={{ marginBottom: 16 }}>
        {items.length === 0 ? (
          <Empty>No recurring expenses yet.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Merchant</th>
                <th>Category</th>
                <th>Schedule</th>
                <th>Next run</th>
                <th>Upcoming runs</th>
                <th className="num">Amount</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} style={{ opacity: r.active ? 1 : 0.55 }}>
                  <td>
                    {r.merchant}
                    {r.description && <div className="muted small">{r.description}</div>}
                  </td>
                  <td>{r.category}</td>
                  <td>{r.schedule}</td>
                  <td>{r.active ? formatDate(r.next_run_on) : <span className="tag">paused</span>}<div className="muted small">{r.displayStatus}</div></td>
                  <td className="small">{r.nextRunDates.length ? r.nextRunDates.map(formatDate).join(', ') : 'No upcoming runs'}</td>
                  <td className="num">
                    {r.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 })} {r.currency}
                  </td>
                  <td className="right">
                    <label className="small">End date
                      <input aria-label={`End date for ${r.merchant}`} type="date" value={r.end_on ?? ''} onChange={(e) => patch(`/api/recurring/${r.id}`, { endOn: e.target.value || null }).then(load).catch(setError)} />
                    </label>
                    <label className="small">Pause until
                      <input aria-label={`Pause until for ${r.merchant}`} type="date" value={r.pause_until ?? ''} onChange={(e) => patch(`/api/recurring/${r.id}`, { pauseUntil: e.target.value || null }).then(load).catch(setError)} />
                    </label>
                    <button className="ghost small" disabled={Boolean(r.skip_next_run)} onClick={() => patch(`/api/recurring/${r.id}`, { skipNextRun: true }).then(load).catch(setError)}>
                      {r.skip_next_run ? 'Skip pending' : 'Skip next run'}
                    </button>
                    <button className="ghost small" onClick={() => patch(`/api/recurring/${r.id}`, { active: !r.active }).then(load).catch(setError)}>
                      {r.active ? 'Pause' : 'Resume'}
                    </button>
                    <button className="ghost small" onClick={() => del(`/api/recurring/${r.id}`).then(load).catch(setError)}>
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>Add recurring expense</h2>
        <form className="form-grid" onSubmit={create}>
          <label>
            Merchant
            <input name="merchant" required placeholder="e.g. AWS, Figma" />
          </label>
          <label>
            Category
            <select name="category" defaultValue="Software">
              {CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Amount
            <input name="amount" type="number" step="0.01" min="0.01" required />
          </label>
          <label>
            Currency
            <select name="currency">
              {CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            First run
            <input name="startOn" type="date" required defaultValue={todayLocal()} />
          </label>
          <label>
            End date (optional)
            <input name="endOn" type="date" />
          </label>
          <label>
            Description
            <input name="description" />
          </label>
          <div className="full">
            <button>Add</button>
          </div>
        </form>
      </section>
    </>
  );
}
