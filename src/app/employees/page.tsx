'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useMe } from '@/components/AppShell';
import { Empty, ErrorBox, Money, Stat } from '@/components/ui';
import { api, patch, post } from '@/lib/client/api';
import { formatINR } from '@/lib/core/money';

interface EmployeeRow {
  userId: number;
  name: string;
  email: string;
  role: string;
  department: string;
  title: string;
  location: string;
  pendingCount: number;
  pendingPaise: number;
  spentPaise: number;
  walletPaise: number;
  subscriptionCount: number;
}

interface SubscriptionRow {
  id: number;
  userId: number;
  userName: string;
  name: string;
  vendor: string;
  costPaise: number;
  billingCycle: string;
  renewalOn: string;
  status: string;
  notes: string;
}

interface Dashboard {
  employees: EmployeeRow[];
  subscriptions: SubscriptionRow[];
  unusedSubscriptions: SubscriptionRow[];
}

export default function EmployeesPage() {
  const { me } = useMe();
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [question, setQuestion] = useState('Give me a detailed overview of every employee, including pending claims, reimbursements, spending patterns and subscriptions.');
  const [answer, setAnswer] = useState<string | null>(null);
  const [sources, setSources] = useState<{ id: string; title: string }[]>([]);
  const [asking, setAsking] = useState(false);

  const load = () => api<Dashboard>('/api/employees').then(setData).catch(setError);

  useEffect(() => {
    if (me?.role !== 'owner') return;
    load();
  }, [me]);

  async function setStatus(id: number, status: string) {
    try {
      await patch(`/api/subscriptions/${id}`, { status });
      load();
    } catch (err) {
      setError(err);
    }
  }

  async function ask(e: FormEvent) {
    e.preventDefault();
    setAsking(true);
    setError(null);
    try {
      const res = await post<{ answer: string; sources: { id: string; title: string }[] }>('/api/employees/ask', { question });
      setAnswer(res.answer);
      setSources(res.sources);
    } catch (err) {
      setError(err);
    } finally {
      setAsking(false);
    }
  }

  if (me && me.role !== 'owner') return <p className="muted">Only the owner can open Employee Management.</p>;
  if (!data) return error ? <ErrorBox error={error} /> : <p className="muted">Loading…</p>;

  const pending = data.employees.reduce((s, e) => s + e.pendingPaise, 0);
  const spend = data.employees.reduce((s, e) => s + e.spentPaise, 0);

  return (
    <>
      <div className="page-head">
        <h1>Employee Management</h1>
      </div>
      <ErrorBox error={error} />

      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <Stat label="Employees" value={data.employees.length} />
        <Stat label="Approved spend" value={<Money paise={spend} />} />
        <Stat label="Pending claims" value={<Money paise={pending} />} />
        <Stat label="Unused subscriptions" value={data.unusedSubscriptions.length} sub="Marked unused and due for review" />
      </div>

      <section className="card ask-box" style={{ marginBottom: 16 }}>
        <h2>Ask about employee finances</h2>
        <p className="muted small">The assistant retrieves profiles, claims, calendars, budgets and subscriptions, then answers in natural language with the underlying figures.</p>
        <form className="stack" onSubmit={ask}>
          <textarea value={question} onChange={(e) => setQuestion(e.target.value)} />
          <div className="row">
            <button disabled={asking}>{asking ? 'Retrieving…' : 'Ask'}</button>
          </div>
        </form>
        {answer && (
          <div style={{ marginTop: 12 }}>
            <div className="answer">{answer}</div>
            {sources.length > 0 && <p className="muted small" style={{ marginTop: 8 }}>Sources: {sources.map((s) => s.title).join(' · ')}</p>}
          </div>
        )}
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>Employee profiles</h2>
        <table>
          <thead>
            <tr>
              <th>Employee</th>
              <th>Role</th>
              <th>Department</th>
              <th className="num">Pending</th>
              <th className="num">Spend</th>
              <th className="num">Wallet</th>
              <th className="num">Subscriptions</th>
            </tr>
          </thead>
          <tbody>
            {data.employees.map((e) => (
              <tr key={e.userId}>
                <td>
                  <Link href={`/employees/${e.userId}`}>{e.name}</Link>
                  <div className="muted small">{e.title} · {e.email}</div>
                </td>
                <td>{e.role}</td>
                <td>{e.department}<div className="muted small">{e.location}</div></td>
                <td className="num">{e.pendingCount} · <Money paise={e.pendingPaise} /></td>
                <td className="num"><Money paise={e.spentPaise} /></td>
                <td className="num"><Money paise={e.walletPaise} /></td>
                <td className="num">{e.subscriptionCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2>Subscriptions</h2>
        {data.subscriptions.length === 0 ? (
          <Empty>No subscriptions recorded.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Subscription</th>
                <th>Cycle</th>
                <th>Renewal</th>
                <th>Status</th>
                <th className="num">Cost</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data.subscriptions.map((s) => (
                <tr key={s.id}>
                  <td><Link href={`/employees/${s.userId}`}>{s.userName}</Link></td>
                  <td>{s.name}<div className="muted small">{s.vendor} · {s.notes}</div></td>
                  <td>{s.billingCycle}</td>
                  <td>{s.renewalOn}</td>
                  <td>{s.status}</td>
                  <td className="num">{formatINR(s.costPaise)}</td>
                  <td>
                    {s.status === 'active' && <button className="secondary" type="button" onClick={() => setStatus(s.id, 'unused')}>Mark unused</button>}
                    {s.status === 'unused' && <button className="secondary" type="button" onClick={() => setStatus(s.id, 'active')}>Mark active</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
