'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import { Empty, ErrorBox, Money, StatusBadge } from '@/components/ui';
import { api, post, qs } from '@/lib/client/api';
import { formatDate } from '@/lib/client/format';
import type { ExpenseStatus } from '@/lib/expenses/types';

interface PaymentRow {
  expenseId: number;
  userName: string;
  merchant: string;
  category: string;
  amountPaise: number;
  status: ExpenseStatus;
  submittedAt: string;
  ageDays: number;
  overdueDays: number;
  followUpCount: number;
  score: number;
  level: 'high' | 'medium' | 'low';
  canFollowUp: boolean;
  nextFollowUpOn: string | null;
  openFollowUpId: number | null;
}

interface PaymentList {
  items: PaymentRow[];
  counts: { high: number; medium: number; low: number };
  scope: 'team' | 'me';
}

interface PaymentDetail {
  followUps: {
    id: number;
    userName: string;
    message: string;
    createdAt: string;
    response: { actorName: string; body: string; createdAt: string } | null;
  }[];
  canRespond: boolean;
}

export default function PaymentsPage() {
  const { me } = useMe();
  const [level, setLevel] = useState('');
  const [data, setData] = useState<PaymentList | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<PaymentDetail | null>(null);
  const [message, setMessage] = useState('Please share an update on this pending payment.');
  const [response, setResponse] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<PaymentList>(`/api/payments${qs({ level: level || undefined })}`).then(setData).catch(setError);
  }, [level]);

  useEffect(load, [load]);

  useEffect(() => {
    if (!selected) {
      setDetail(null);
      return;
    }
    api<PaymentDetail>(`/api/payments/${selected}`).then(setDetail).catch(setError);
  }, [selected]);

  async function followUp(expenseId: number) {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/expenses/${expenseId}/follow-up`, { message });
      load();
      setSelected(expenseId);
      setDetail(await api<PaymentDetail>(`/api/payments/${expenseId}`));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  async function respond(followUpId: number) {
    setBusy(true);
    setError(null);
    try {
      await post(`/api/payments/follow-ups/${followUpId}/respond`, { body: response });
      setResponse('');
      load();
      if (selected) setDetail(await api<PaymentDetail>(`/api/payments/${selected}`));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (!me) return null;
  const selectedRow = data?.items.find((row) => row.expenseId === selected) ?? null;

  return (
    <>
      <div className="page-head">
        <h1>Payments</h1>
      </div>
      <ErrorBox error={error} />
      <div className="grid grid-3">
        <button className="card stat secondary" onClick={() => setLevel(level === 'high' ? '' : 'high')}>
          <h2>High priority</h2>
          <div className="value">{data?.counts.high ?? '—'}</div>
        </button>
        <button className="card stat secondary" onClick={() => setLevel(level === 'medium' ? '' : 'medium')}>
          <h2>Medium priority</h2>
          <div className="value">{data?.counts.medium ?? '—'}</div>
        </button>
        <button className="card stat secondary" onClick={() => setLevel(level === 'low' ? '' : 'low')}>
          <h2>Low priority</h2>
          <div className="value">{data?.counts.low ?? '—'}</div>
        </button>
      </div>

      <section className="card" style={{ marginTop: 16 }}>
        <h2>{data?.scope === 'team' ? 'Pending team payments' : 'My pending payments'}</h2>
        <p className="muted small">
          Priority uses days overdue after the 7-day payment window, payment age, outstanding amount, and previous follow-ups.
        </p>
        {!data ? (
          <p className="muted">Loading…</p>
        ) : data.items.length === 0 ? (
          <Empty>No pending payments in this view.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Priority</th>
                <th>Payment</th>
                <th>Waiting</th>
                <th>Follow-ups</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((row) => (
                <tr key={row.expenseId} className="clickable" onClick={() => setSelected(row.expenseId)}>
                  <td><span className={`priority ${row.level}`}>{row.level}</span></td>
                  <td>
                    <Link href={`/expenses/${row.expenseId}`} onClick={(e) => e.stopPropagation()}>{row.merchant}</Link>
                    <div className="muted small">{row.userName} · {row.category} · <StatusBadge status={row.status} /></div>
                  </td>
                  <td>
                    {row.ageDays} days
                    <div className="muted small">{row.overdueDays} overdue · submitted {formatDate(row.submittedAt)}</div>
                  </td>
                  <td>{row.followUpCount}</td>
                  <td className="num"><Money paise={row.amountPaise} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {selectedRow && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2>Follow-up · {selectedRow.merchant}</h2>
          {selectedRow.canFollowUp ? (
            <div className="stack">
              <textarea value={message} onChange={(e) => setMessage(e.target.value)} />
              <button disabled={busy || message.trim().length < 3} onClick={() => followUp(selectedRow.expenseId)}>Raise follow-up</button>
            </div>
          ) : (
            <p className="muted small">
              {selectedRow.nextFollowUpOn
                ? `The next follow-up can be raised on ${selectedRow.nextFollowUpOn}.`
                : 'Follow-ups are available 7 days after submission, then every 7 days while the payment stays unresolved.'}
            </p>
          )}

          <div className="stack" style={{ marginTop: 12 }}>
            {(detail?.followUps ?? []).map((item) => (
              <div key={item.id}>
                <strong>{item.userName}</strong>
                <div>{item.message}</div>
                {item.response ? (
                  <p className="muted small">Response from {item.response.actorName}: {item.response.body}</p>
                ) : detail?.canRespond && isAdmin(me) ? (
                  <div className="stack" style={{ marginTop: 8 }}>
                    <textarea value={response} onChange={(e) => setResponse(e.target.value)} placeholder="Update or explanation" />
                    <button disabled={busy || response.trim().length < 3} onClick={() => respond(item.id)}>Send response</button>
                  </div>
                ) : (
                  <p className="muted small">Waiting for an admin or owner response.</p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
