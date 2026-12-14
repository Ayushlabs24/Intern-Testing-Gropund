'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import { ErrorBox, Money, ProgressBar, Stat, StatusBadge } from '@/components/ui';
import { api, post, qs } from '@/lib/client/api';
import { formatDate, thisMonth, timeAgo } from '@/lib/client/format';
import type { BudgetWithSpend } from '@/lib/budgets/service';
import type { Expense } from '@/lib/expenses/types';
import type { NotificationRow } from '@/lib/notifications/service';

interface Summary {
  totalPaise: number;
  count: number;
  scope: 'team' | 'me';
  pending: { count: number; totalPaise: number };
}

export default function Dashboard() {
  const { me } = useMe();
  const month = thisMonth();
  const [balance, setBalance] = useState<number | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [budgets, setBudgets] = useState<BudgetWithSpend[]>([]);
  const [queue, setQueue] = useState<Expense[]>([]);
  const [mine, setMine] = useState<Expense[]>([]);
  const [notes, setNotes] = useState<NotificationRow[]>([]);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (!me) return;
    Promise.all([
      api<{ balancePaise: number }>('/api/wallet'),
      api<Summary>(`/api/reports/monthly${qs({ month })}`),
      api<{ budgets: BudgetWithSpend[] }>(`/api/budgets${qs({ month })}`),
      api<{ items: Expense[] }>(`/api/expenses${qs({ userId: me.userId })}`),
      isAdmin(me) ? api<{ items: Expense[] }>(`/api/expenses${qs({ status: 'submitted' })}`) : Promise.resolve({ items: [] }),
      api<{ items: NotificationRow[] }>('/api/notifications'),
    ])
      .then(([w, s, b, m, q, n]) => {
        setBalance(w.balancePaise);
        setSummary(s);
        setBudgets(b.budgets);
        setMine(m.items.slice(0, 6));
        setQueue(q.items.filter((e) => e.user_id !== me.userId).slice(0, 8));
        setNotes(n.items.slice(0, 8));
      })
      .catch(setError);
  }, [me, month]);

  if (!me) return null;
  const watch = budgets.filter((b) => b.state !== 'ok');

  return (
    <>
      <div className="page-head">
        <h1>Good to see you, {me.name.split(' ')[0]}</h1>
        <Link href="/expenses?new=1">
          <button>New expense</button>
        </Link>
      </div>
      <ErrorBox error={error} />

      <div className="grid grid-4">
        <Stat label="Wallet" value={<Money paise={balance} />} sub={<Link href="/wallet">View ledger</Link>} />
        <Stat
          label={summary?.scope === 'team' ? 'Team spend this month' : 'My spend this month'}
          value={<Money paise={summary?.totalPaise} />}
          sub={`${summary?.count ?? 0} approved claims`}
        />
        <Stat label="Awaiting approval" value={summary?.pending.count ?? '—'} sub={<Money paise={summary?.pending.totalPaise} />} />
        <Stat label="Budgets to watch" value={watch.length} sub={<Link href="/budgets">Open budgets</Link>} />
      </div>

      <div className="grid grid-2" style={{ marginTop: 16 }}>
        {isAdmin(me) && (
          <section className="card">
            <h2>Approval queue</h2>
            {queue.length === 0 ? (
              <p className="muted">Nothing waiting. Nice.</p>
            ) : (
              <table>
                <tbody>
                  {queue.map((e) => (
                    <tr key={e.id}>
                      <td>
                        <Link href={`/expenses/${e.id}`}>{e.merchant}</Link>
                        <div className="muted small">
                          {e.user_name} · {formatDate(e.spent_on)}
                        </div>
                      </td>
                      <td className="num">
                        <Money paise={e.amount_paise} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}

        <section className="card">
          <h2>My recent claims</h2>
          <table>
            <tbody>
              {mine.map((e) => (
                <tr key={e.id}>
                  <td>
                    <Link href={`/expenses/${e.id}`}>{e.merchant}</Link>
                    <div className="muted small">{formatDate(e.spent_on)}</div>
                  </td>
                  <td>
                    <StatusBadge status={e.status} />
                  </td>
                  <td className="num">
                    <Money paise={e.amount_paise} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="card">
          <h2>Budgets</h2>
          <div className="stack">
            {budgets.slice(0, 6).map((b) => (
              <div key={b.id}>
                <div className="row small">
                  <strong>{b.category}</strong>
                  <span className="muted">{b.user_id === null ? 'Team' : b.user_name}</span>
                  <span className="spacer" />
                  <Money paise={b.spentPaise} /> / <Money paise={b.amount_paise} />
                </div>
                <ProgressBar percent={b.percent} state={b.state} />
              </div>
            ))}
            {budgets.length === 0 && <p className="muted">No budgets yet.</p>}
          </div>
        </section>

        <section className="card">
          <div className="row">
            <h2 style={{ margin: 0 }}>Notifications</h2>
            <span className="spacer" />
            <button className="ghost small" onClick={() => post('/api/notifications').then(() => setNotes((n) => n.map((x) => ({ ...x, read_at: 'now' }))))}>
              Mark all read
            </button>
          </div>
          <ul className="timeline" style={{ marginTop: 8 }}>
            {notes.map((n) => (
              <li key={n.id} style={{ opacity: n.read_at ? 0.6 : 1 }}>
                {n.link ? <Link href={n.link}>{n.title}</Link> : n.title}
                <div className="muted small">
                  {n.body} · {timeAgo(n.created_at)}
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}
