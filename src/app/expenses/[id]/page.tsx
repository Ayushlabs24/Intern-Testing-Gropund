'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import ExpenseForm, { type ExpenseFormValues } from '@/components/ExpenseForm';
import { ErrorBox, Money, StatusBadge } from '@/components/ui';
import { api, del, patch, post } from '@/lib/client/api';
import { formatDate, formatDateTime } from '@/lib/client/format';
import type { Expense, ExpenseEvent } from '@/lib/expenses/types';
import { STATUS_LABEL } from '@/lib/expenses/workflow';

interface PaymentInfo {
  payment: {
    level: 'high' | 'medium' | 'low';
    ageDays: number;
    overdueDays: number;
    followUpCount: number;
    canFollowUp: boolean;
    nextFollowUpOn: string | null;
  } | null;
  followUps: {
    id: number;
    userName: string;
    message: string;
    response: { actorName: string; body: string } | null;
  }[];
  history: { id: number; kind: string; note: string; actorName: string | null; createdAt: string }[];
  canRespond: boolean;
}

interface Detail {
  expense: Expense;
  events: ExpenseEvent[];
  problems: string[];
  canEdit: boolean;
  canDecide: boolean;
  payment: PaymentInfo | null;
}

export default function ExpenseDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { me } = useMe();
  const router = useRouter();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState('');
  const [followUp, setFollowUp] = useState('Please share an update on this pending payment.');
  const [response, setResponse] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(() => {
    api<Detail>(`/api/expenses/${id}`).then(setDetail).catch(setError);
  }, [id]);

  useEffect(load, [load]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNote('');
      load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function save(values: ExpenseFormValues) {
    const { submit, ...fields } = values;
    await patch(`/api/expenses/${id}`, fields);
    if (submit) await post(`/api/expenses/${id}/submit`);
    setEditing(false);
    load();
  }

  if (!detail) return error ? <ErrorBox error={error} /> : <p className="muted">Loading…</p>;
  const { expense: e, events, problems, canEdit, canDecide, payment } = detail;
  const own = e.user_id === me?.userId;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="muted small">
            <Link href="/expenses">Expenses</Link> / #{e.id}
          </div>
          <h1>
            {e.merchant} <StatusBadge status={e.status} />
          </h1>
        </div>
        <div className="row">
          {canEdit && !editing && (
            <button className="secondary" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {own && (e.status === 'draft' || e.status === 'rejected') && !editing && (
            <button disabled={busy || problems.length > 0} onClick={() => act(() => post(`/api/expenses/${id}/submit`))}>
              Submit for approval
            </button>
          )}
          {own && e.status === 'draft' && (
            <button
              className="danger"
              disabled={busy}
              onClick={() => act(async () => {
                await del(`/api/expenses/${id}`);
                router.push('/expenses');
              })}
            >
              Delete
            </button>
          )}
        </div>
      </div>

      <ErrorBox error={error} />
      {problems.length > 0 && (
        <div className="alert info" style={{ marginBottom: 12 }}>
          Fix these before submitting:
          <ul>
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-2">
        <section className="card">
          {editing ? (
            <>
              <h2>Edit claim</h2>
              <ExpenseForm initial={e} onSave={save} onCancel={() => setEditing(false)} allowSubmit={e.status === 'draft' || e.status === 'rejected'} />
            </>
          ) : (
            <>
              <h2>Claim</h2>
              <table>
                <tbody>
                  <tr><td className="muted">Amount</td><td className="num"><strong><Money paise={e.amount_paise} /></strong></td></tr>
                  {e.currency !== 'INR' && (
                    <tr><td className="muted">Original</td><td className="num">{e.original_amount} {e.currency} @ {e.fx_rate}</td></tr>
                  )}
                  <tr><td className="muted">Category</td><td className="num">{e.category}</td></tr>
                  <tr><td className="muted">Spent on</td><td className="num">{formatDate(e.spent_on)}</td></tr>
                  <tr><td className="muted">Claimed by</td><td className="num">{e.user_name}</td></tr>
                  <tr><td className="muted">Source</td><td className="num">{e.source}</td></tr>
                  {e.decided_by_name && (
                    <tr><td className="muted">Decided by</td><td className="num">{e.decided_by_name}{e.decision_note ? ` — “${e.decision_note}”` : ''}</td></tr>
                  )}
                </tbody>
              </table>
              {e.description && <p>{e.description}</p>}
            </>
          )}
        </section>

        <section className="card">
          <h2>History</h2>
          <ul className="timeline">
            {events.map((ev) => (
              <li key={ev.id}>
                <strong>{ev.from_status ? STATUS_LABEL[ev.to_status] : 'Created'}</strong> by {ev.actor_name}
                <div className="muted small">{formatDateTime(ev.created_at)}</div>
                {ev.note && <div className="small">“{ev.note}”</div>}
              </li>
            ))}
          </ul>

          {payment && (payment.payment || payment.history.length > 0) && (
            <div style={{ marginTop: 16 }}>
              {payment.payment && (
                <>
                  <h3>Payment priority</h3>
                  <p>
                    <span className={`priority ${payment.payment.level}`}>{payment.payment.level}</span>
                    {' '}· {payment.payment.ageDays} days waiting · {payment.payment.overdueDays} overdue · {payment.payment.followUpCount} follow-up(s)
                  </p>
                </>
              )}
              {own && payment.payment?.canFollowUp && (
                <div className="stack">
                  <textarea value={followUp} onChange={(ev) => setFollowUp(ev.target.value)} />
                  <button disabled={busy || followUp.trim().length < 3} onClick={() => act(() => post(`/api/expenses/${id}/follow-up`, { message: followUp }))}>
                    Raise follow-up
                  </button>
                </div>
              )}
              {own && payment.payment && !payment.payment.canFollowUp && payment.payment.nextFollowUpOn && (
                <p className="muted small">Next follow-up available on {payment.payment.nextFollowUpOn}.</p>
              )}
              {payment.followUps.map((item) => (
                <div key={item.id} style={{ marginTop: 8 }}>
                  <div className="small"><strong>{item.userName}</strong>: {item.message}</div>
                  {item.response ? (
                    <div className="muted small">Response from {item.response.actorName}: {item.response.body}</div>
                  ) : payment.canRespond ? (
                    <div className="stack" style={{ marginTop: 8 }}>
                      <textarea value={response} onChange={(ev) => setResponse(ev.target.value)} placeholder="Update or explanation" />
                      <button disabled={busy || response.trim().length < 3} onClick={() => act(() => post(`/api/payments/follow-ups/${item.id}/respond`, { body: response }))}>
                        Send response
                      </button>
                    </div>
                  ) : null}
                </div>
              ))}
              {payment.history.length > 0 && (
                <>
                  <h3 style={{ marginTop: 16 }}>Request history</h3>
                  <ul className="timeline">
                    {payment.history.map((item) => (
                      <li key={item.id}>
                        <strong>{item.kind.replace('_', ' ')}</strong>
                        {item.actorName ? ` by ${item.actorName}` : ''}
                        <div className="muted small">{formatDateTime(item.createdAt)}</div>
                        <div className="small">{item.note}</div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}

          {isAdmin(me) && canDecide && (e.status === 'submitted' || e.status === 'approved') && (
            <div className="stack" style={{ marginTop: 16 }}>
              <h3>Decision</h3>
              <textarea value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="Note (required to reject)" />
              <div className="row">
                {e.status === 'submitted' && (
                  <button disabled={busy} onClick={() => act(() => post(`/api/expenses/${id}/approve`, { note: note || undefined }))}>
                    Approve
                  </button>
                )}
                {e.status === 'approved' && (
                  <button disabled={busy} onClick={() => act(() => post(`/api/expenses/${id}/reimburse`))}>
                    Reimburse to wallet
                  </button>
                )}
                <button className="danger" disabled={busy} onClick={() => act(() => post(`/api/expenses/${id}/reject`, { note }))}>
                  Reject
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
