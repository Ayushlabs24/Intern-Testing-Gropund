'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMe } from '@/components/AppShell';
import { Empty, ErrorBox, Money, Stat, StatusBadge } from '@/components/ui';
import { api, patch, post, qs } from '@/lib/client/api';
import { formatDate, thisMonth } from '@/lib/client/format';
import { formatINR } from '@/lib/core/money';
import type { ExpenseStatus } from '@/lib/expenses/types';

interface Claim {
  id: number;
  merchant: string;
  category: string;
  amountPaise: number;
  spentOn: string;
  status: ExpenseStatus;
  decisionNote: string | null;
  reimbursedAt: string | null;
}

interface Detail {
  profile: {
    userId: number;
    name: string;
    email: string;
    role: string;
    joinedAt: string;
    phone: string;
    department: string;
    title: string;
    employeeCode: string;
    location: string;
    managerName: string;
    emergencyContact: string;
    notes: string;
  };
  walletPaise: number;
  counts: Record<string, number>;
  expenses: Claim[];
  pending: Claim[];
  approved: Claim[];
  rejected: Claim[];
  reimbursed: Claim[];
  patterns: {
    byCategory: { category: string; count: number; totalPaise: number }[];
    monthly: { month: string; count: number; totalPaise: number }[];
    merchants: { merchant: string; count: number; totalPaise: number }[];
  };
  subscriptions: { id: number; name: string; vendor: string; costPaise: number; billingCycle: string; renewalOn: string; status: string; notes: string }[];
  budgets: { category: string; amountPaise: number }[];
  recurring: { id: number; merchant: string; amount: number; currency: string; nextRunOn: string; active: number }[];
}

interface CalendarData {
  month: string;
  expenses: { id: number; merchant: string; amountPaise: number; date: string; status: string }[];
  reimbursements: { id: number; merchant: string; amountPaise: number; date: string }[];
  recurring: { id: number; merchant: string; date: string }[];
  subscriptions: { id: number; name: string; date: string }[];
}

function monthDays(month: string) {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const startPad = first.getUTCDay();
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: { date: string | null; day: number | null }[] = [];
  for (let i = 0; i < startPad; i++) cells.push({ date: null, day: null });
  for (let d = 1; d <= last; d++) cells.push({ date: `${month}-${String(d).padStart(2, '0')}`, day: d });
  return cells;
}

export default function EmployeeDetailPage() {
  const { me } = useMe();
  const params = useParams<{ userId: string }>();
  const userId = Number(params.userId);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [calendar, setCalendar] = useState<CalendarData | null>(null);
  const [month, setMonth] = useState(thisMonth());
  const [error, setError] = useState<unknown>(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);

  useEffect(() => {
    if (me?.role !== 'owner' || !userId) return;
    api<Detail>(`/api/employees/${userId}`).then((d) => {
      setDetail(d);
      setQuestion(`Give me every financial detail for ${d.profile.name}, including claims, reimbursements, calendar items and subscriptions.`);
    }).catch(setError);
  }, [me, userId]);

  useEffect(() => {
    if (me?.role !== 'owner' || !userId) return;
    api<CalendarData>(`/api/employees/${userId}/calendar${qs({ month })}`).then(setCalendar).catch(setError);
  }, [me, userId, month]);

  const byDate = useMemo(() => {
    const map = new Map<string, string[]>();
    const add = (date: string, label: string) => map.set(date, [...(map.get(date) ?? []), label]);
    for (const e of calendar?.expenses ?? []) add(e.date, `${e.merchant} ${formatINR(e.amountPaise)}`);
    for (const e of calendar?.reimbursements ?? []) add(e.date, `Paid ${e.merchant}`);
    for (const e of calendar?.recurring ?? []) add(e.date, `Recurring ${e.merchant}`);
    for (const e of calendar?.subscriptions ?? []) add(e.date, `Renews ${e.name}`);
    return map;
  }, [calendar]);

  async function ask(e: FormEvent) {
    e.preventDefault();
    try {
      const res = await post<{ answer: string }>('/api/employees/ask', { question });
      setAnswer(res.answer);
    } catch (err) {
      setError(err);
    }
  }

  async function saveProfile(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const next = await patch<Detail>(`/api/employees/${userId}`, {
        phone: f.get('phone'),
        department: f.get('department'),
        title: f.get('title'),
        location: f.get('location'),
        managerName: f.get('managerName'),
        emergencyContact: f.get('emergencyContact'),
        notes: f.get('notes'),
      });
      setDetail(next);
    } catch (err) {
      setError(err);
    }
  }

  async function addSubscription(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try {
      await post('/api/subscriptions', {
        userId,
        name: f.get('name'),
        vendor: f.get('vendor'),
        cost: Number(f.get('cost')),
        billingCycle: f.get('billingCycle'),
        renewalOn: f.get('renewalOn'),
        notes: f.get('notes'),
      });
      setDetail(await api<Detail>(`/api/employees/${userId}`));
      setCalendar(await api<CalendarData>(`/api/employees/${userId}/calendar${qs({ month })}`));
      form.reset();
    } catch (err) {
      setError(err);
    }
  }

  if (me && me.role !== 'owner') return <p className="muted">Only the owner can open Employee Management.</p>;
  if (!detail) return error ? <ErrorBox error={error} /> : <p className="muted">Loading…</p>;
  const p = detail.profile;

  return (
    <>
      <div className="page-head">
        <h1>{p.name}</h1>
        <Link href="/employees">All employees</Link>
      </div>
      <ErrorBox error={error} />

      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <Stat label="Pending" value={detail.counts.pending} sub={<Money paise={detail.pending.reduce((s, e) => s + e.amountPaise, 0)} />} />
        <Stat label="Approved" value={detail.counts.approved} />
        <Stat label="Rejected" value={detail.counts.rejected} />
        <Stat label="Wallet" value={<Money paise={detail.walletPaise} />} />
      </div>

      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <section className="card">
          <h2>Profile</h2>
          <p><strong>{p.title}</strong> · {p.department} · {p.employeeCode}</p>
          <p className="muted">{p.email} · joined {formatDate(p.joinedAt)} · {p.role}</p>
          <form className="form-grid" onSubmit={saveProfile}>
            <label>Phone<input name="phone" defaultValue={p.phone} /></label>
            <label>Department<input name="department" defaultValue={p.department} /></label>
            <label>Title<input name="title" defaultValue={p.title} /></label>
            <label>Location<input name="location" defaultValue={p.location} /></label>
            <label>Manager<input name="managerName" defaultValue={p.managerName} /></label>
            <label>Emergency contact<input name="emergencyContact" defaultValue={p.emergencyContact} /></label>
            <label className="full">Notes<textarea name="notes" defaultValue={p.notes} /></label>
            <div className="full"><button>Save profile</button></div>
          </form>
        </section>

        <section className="card ask-box">
          <h2>Ask about {p.name}</h2>
          <form className="stack" onSubmit={ask}>
            <textarea value={question} onChange={(e) => setQuestion(e.target.value)} />
            <button>Ask</button>
          </form>
          {answer && <div className="answer" style={{ marginTop: 12 }}>{answer}</div>}
        </section>
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="row" style={{ marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>Calendar</h2>
          <span className="spacer" />
          <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </div>
        <div className="cal">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} className="dow">{d}</div>)}
          {monthDays(month).map((cell, i) => (
            <div key={cell.date ?? `pad-${i}`} className={`day ${cell.date ? '' : 'muted-day'}`}>
              {cell.day && <strong>{cell.day}</strong>}
              {(cell.date ? byDate.get(cell.date) ?? [] : []).slice(0, 3).map((label) => (
                <span key={label} className="pip">{label}</span>
              ))}
            </div>
          ))}
        </div>
        <p className="muted small" style={{ marginTop: 8 }}>Shows daily expenses, reimbursements, recurring payments and subscription renewals.</p>
      </section>

      <div className="grid grid-2" style={{ marginBottom: 16 }}>
        <section className="card">
          <h2>Spending patterns</h2>
          {detail.patterns.byCategory.length === 0 ? <Empty>No approved spend yet.</Empty> : (
            <table>
              <tbody>
                {detail.patterns.byCategory.map((c) => (
                  <tr key={c.category}><td>{c.category}</td><td className="num">{c.count}</td><td className="num"><Money paise={c.totalPaise} /></td></tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="muted small">Monthly: {detail.patterns.monthly.map((m) => `${m.month} ${formatINR(m.totalPaise)}`).join(' · ')}</p>
        </section>
        <section className="card">
          <h2>Budgets and recurring</h2>
          <p>Budgets: {detail.budgets.map((b) => `${b.category} ${formatINR(b.amountPaise)}`).join(', ') || 'none'}</p>
          <p>Recurring: {detail.recurring.map((r) => `${r.merchant} ${r.amount} ${r.currency} on ${r.nextRunOn}`).join('; ') || 'none'}</p>
        </section>
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>Subscriptions</h2>
        <table>
          <thead><tr><th>Name</th><th>Cycle</th><th>Renewal</th><th>Status</th><th className="num">Cost</th></tr></thead>
          <tbody>
            {detail.subscriptions.map((s) => (
              <tr key={s.id}><td>{s.name}<div className="muted small">{s.vendor}</div></td><td>{s.billingCycle}</td><td>{s.renewalOn}</td><td>{s.status}</td><td className="num"><Money paise={s.costPaise} /></td></tr>
            ))}
          </tbody>
        </table>
        <form className="form-grid" style={{ marginTop: 12 }} onSubmit={addSubscription}>
          <label>Name<input name="name" required /></label>
          <label>Vendor<input name="vendor" required /></label>
          <label>Cost (₹)<input name="cost" type="number" step="0.01" required /></label>
          <label>Cycle
            <select name="billingCycle" defaultValue="monthly">
              <option value="monthly">monthly</option>
              <option value="quarterly">quarterly</option>
              <option value="yearly">yearly</option>
            </select>
          </label>
          <label>Renewal date<input name="renewalOn" type="date" required /></label>
          <label>Notes<input name="notes" /></label>
          <div className="full"><button>Assign subscription</button></div>
        </form>
      </section>

      {([
        ['Pending claims', detail.pending],
        ['Approved expenses', detail.approved],
        ['Rejected expenses', detail.rejected],
        ['Reimbursements', detail.reimbursed],
      ] as const).map(([title, rows]) => (
        <section className="card" key={title} style={{ marginBottom: 16 }}>
          <h2>{title}</h2>
          {rows.length === 0 ? <Empty>None.</Empty> : (
            <table>
              <thead><tr><th>Date</th><th>Merchant</th><th>Status</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td>{formatDate(e.spentOn)}</td>
                    <td><Link href={`/expenses/${e.id}`}>{e.merchant}</Link><div className="muted small">{e.category}{e.decisionNote ? ` · ${e.decisionNote}` : ''}{e.reimbursedAt ? ` · paid ${formatDate(e.reimbursedAt)}` : ''}</div></td>
                    <td><StatusBadge status={e.status} /></td>
                    <td className="num"><Money paise={e.amountPaise} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ))}

      <section className="card">
        <h2>Expense history</h2>
        <table>
          <thead><tr><th>Date</th><th>Merchant</th><th>Status</th><th className="num">Amount</th></tr></thead>
          <tbody>
            {detail.expenses.map((e) => (
              <tr key={e.id}>
                <td>{formatDate(e.spentOn)}</td>
                <td><Link href={`/expenses/${e.id}`}>{e.merchant}</Link><div className="muted small">{e.category}{e.decisionNote ? ` · ${e.decisionNote}` : ''}</div></td>
                <td><StatusBadge status={e.status} /></td>
                <td className="num"><Money paise={e.amountPaise} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
