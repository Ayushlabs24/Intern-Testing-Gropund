'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import { Empty, ErrorBox, Money, MonthPicker, ProgressBar } from '@/components/ui';
import { api, del, patch, post, qs } from '@/lib/client/api';
import { formatDateTime, thisMonth } from '@/lib/client/format';
import { CATEGORIES } from '@/lib/core/constants';
import type { BudgetWithSpend } from '@/lib/budgets/service';

interface Alert {
  id: number;
  category: string;
  user_id: number | null;
  threshold: number;
  spent_paise: number;
  budget_paise: number;
  created_at: string;
}

export default function BudgetsPage() {
  const { me } = useMe();
  const [month, setMonth] = useState(thisMonth());
  const [budgets, setBudgets] = useState<BudgetWithSpend[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [members, setMembers] = useState<{ userId: number; name: string }[]>([]);
  const [updatingRollover, setUpdatingRollover] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(() => {
    api<{ budgets: BudgetWithSpend[] }>(`/api/budgets${qs({ month })}`).then((r) => setBudgets(r.budgets)).catch(setError);
    api<Alert[]>(`/api/budgets/alerts${qs({ month })}`).then(setAlerts).catch(setError);
  }, [month]);

  useEffect(load, [load]);
  useEffect(() => {
    if (isAdmin(me)) api<{ members: { userId: number; name: string }[] }>('/api/team').then((t) => setMembers(t.members));
  }, [me]);

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const f = new FormData(formEl);
    setError(null);
    try {
      await post('/api/budgets', {
        category: f.get('category'),
        amount: Number(f.get('amount')),
        userId: f.get('userId') ? Number(f.get('userId')) : undefined,
      });
      formEl.reset();
      load();
    } catch (err) {
      setError(err);
    }
  }

  async function toggleRollover(budget: BudgetWithSpend, enabled: boolean) {
    setError(null);
    setUpdatingRollover(budget.id);
    try {
      await patch(`/api/budgets/${budget.id}`, { enabled });
      load();
    } catch (err) {
      setError(err);
    } finally {
      setUpdatingRollover(null);
    }
  }

  const team = budgets.filter((b) => b.user_id === null);
  const personal = budgets.filter((b) => b.user_id !== null);

  const renderRows = (rows: BudgetWithSpend[]) =>
    rows.length === 0 ? (
      <Empty>None yet.</Empty>
    ) : (
      <table>
        <thead>
          <tr>
            <th>Category</th>
            {rows[0].user_id !== null && <th>Person</th>}
            <th style={{ width: '35%' }}>Progress</th>
            <th className="num">Spent</th>
            <th className="num">Base</th>
            <th className="num">Rollover</th>
            <th className="num">Effective limit</th>
            <th className="num">Left</th>
            {isAdmin(me) && <th>Rollover setting</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((b) => (
            <tr key={b.id}>
              <td>{b.category}</td>
              {b.user_id !== null && <td>{b.user_name}</td>}
              <td>
                <ProgressBar percent={b.percent} state={b.state} />
                <div className="muted small">{b.percent}%</div>
              </td>
              <td className="num"><Money paise={b.spentPaise} /></td>
              <td className="num"><Money paise={b.amount_paise} /></td>
              <td className="num"><Money paise={b.rolloverAmountPaise} /></td>
              <td className="num"><Money paise={b.effectiveLimitPaise} /></td>
              <td className="num" style={{ color: b.remainingPaise < 0 ? 'var(--danger)' : undefined }}>
                <Money paise={b.remainingPaise} />
              </td>
              {isAdmin(me) && (
                <td>
                  <label>
                    <input
                      type="checkbox"
                      checked={b.rolloverSettingEnabled}
                      disabled={updatingRollover === b.id}
                      onChange={(event) => toggleRollover(b, event.target.checked)}
                    />{' '}
                    {b.rolloverEffectiveMonth
                      ? `${b.rolloverSettingEnabled ? 'On' : 'Off'} from ${b.rolloverEffectiveMonth}`
                      : 'Off'}
                  </label>
                  <button className="ghost small" onClick={() => del(`/api/budgets/${b.id}`).then(load).catch(setError)}>
                    Remove
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    );

  return (
    <>
      <div className="page-head">
        <h1>Budgets</h1>
        <MonthPicker value={month} onChange={setMonth} />
      </div>
      <ErrorBox error={error} />

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>Team budgets</h2>
        {renderRows(team)}
      </section>
      <section className="card" style={{ marginBottom: 16 }}>
        <h2>Personal budgets</h2>
        {renderRows(personal)}
      </section>

      <div className="grid grid-2">
        {isAdmin(me) && (
          <section className="card">
            <h2>Set a monthly budget</h2>
            <form className="form-grid" onSubmit={save}>
              <label>
                Category
                <select name="category">
                  {CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                Amount per month (₹)
                <input name="amount" type="number" min="1" step="1" required />
              </label>
              <label className="full">
                Applies to
                <select name="userId">
                  <option value="">Whole team</option>
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="full">
                <button>Save budget</button>
              </div>
            </form>
          </section>
        )}
        <section className="card">
          <h2>Alerts this month</h2>
          {alerts.length === 0 ? (
            <Empty>No alerts.</Empty>
          ) : (
            <ul className="timeline">
              {alerts.map((a) => (
                <li key={a.id}>
                  <strong>{a.category}</strong> {a.user_id === null ? 'team' : 'personal'} budget reached {a.threshold}%
                  <div className="muted small">
                    <Money paise={a.spent_paise} /> of <Money paise={a.budget_paise} /> · {formatDateTime(a.created_at)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
