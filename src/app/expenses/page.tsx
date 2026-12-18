'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import type { ExpenseFormValues } from '@/components/ExpenseForm';
import SmartExpenseCapture from '@/components/SmartExpenseCapture';
import { Empty, ErrorBox, Money, StatusBadge } from '@/components/ui';
import { api, post, qs } from '@/lib/client/api';
import { formatDate } from '@/lib/client/format';
import { CATEGORIES } from '@/lib/core/constants';
import { STATUSES, type Expense } from '@/lib/expenses/types';
import { STATUS_LABEL } from '@/lib/expenses/workflow';

interface Page {
  items: Expense[];
  total: number;
  totalPaise: number;
  nextCursor: string | null;
}

interface Filters {
  status: string;
  category: string;
  userId: string;
  from: string;
  to: string;
  q: string;
}

const EMPTY: Filters = { status: '', category: '', userId: '', from: '', to: '', q: '' };

function ExpensesPage() {
  const { me } = useMe();
  const router = useRouter();
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [page, setPage] = useState<Page | null>(null);
  const [members, setMembers] = useState<{ userId: number; name: string }[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [showForm, setShowForm] = useState(params.get('new') === '1');
  const [error, setError] = useState<unknown>(null);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setPage(await api<Page>(`/api/expenses${qs({ ...filters })}`));
      setSelected(new Set());
    } catch (e) {
      setError(e);
    }
  }, [filters]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (isAdmin(me)) api<{ members: { userId: number; name: string }[] }>('/api/team').then((t) => setMembers(t.members));
  }, [me]);

  async function loadMore() {
    if (!page?.nextCursor) return;
    const next = await api<Page>(`/api/expenses${qs({ ...filters, cursor: page.nextCursor })}`);
    setPage({ ...next, items: [...page.items, ...next.items] });
  }

  async function create(values: ExpenseFormValues) {
    const expense = await post<Expense>('/api/expenses', values);
    setShowForm(false);
    router.push(`/expenses/${expense.id}`);
  }

  async function approveSelected() {
    const res = await post<{ requested: number; approved: number[]; failed: { id: number; error: string }[] }>(
      '/api/expenses/bulk-approve',
      { ids: [...selected] },
    );
    setFlash(
      `Approved ${res.approved.length} of ${res.requested}.` +
        (res.failed.length ? ` Failed: ${res.failed.map((f) => `#${f.id} (${f.error})`).join(', ')}` : ''),
    );
    await load();
  }

  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setFilters((f) => ({ ...f, [k]: e.target.value }));
  const admin = isAdmin(me);
  const selectable = (e: Expense) => admin && e.status === 'submitted' && e.user_id !== me?.userId;

  return (
    <>
      <div className="page-head">
        <h1>Expenses</h1>
        <button onClick={() => setShowForm((s) => !s)}>{showForm ? 'Close' : 'New expense'}</button>
      </div>

      {showForm && (
        <SmartExpenseCapture
          onSaveManual={create}
          onCreated={(expense) => {
            setShowForm(false);
            router.push(`/expenses/${expense.id}`);
          }}
          onCancel={() => setShowForm(false)}
        />
      )}

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="row">
          <label>
            Search
            <input value={filters.q} onChange={set('q')} placeholder="Merchant or description" />
          </label>
          <label>
            Status
            <select value={filters.status} onChange={set('status')}>
              <option value="">All</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Category
            <select value={filters.category} onChange={set('category')}>
              <option value="">All</option>
              {CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          {admin && (
            <label>
              Person
              <select value={filters.userId} onChange={set('userId')}>
                <option value="">Everyone</option>
                {members.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            From
            <input type="date" value={filters.from} onChange={set('from')} />
          </label>
          <label>
            To
            <input type="date" value={filters.to} onChange={set('to')} />
          </label>
          <span className="spacer" />
          <button className="ghost" onClick={() => setFilters(EMPTY)}>
            Clear
          </button>
        </div>
      </section>

      <ErrorBox error={error} />
      {flash && <div className="alert info" style={{ marginBottom: 12 }}>{flash}</div>}

      <section className="card">
        <div className="row" style={{ marginBottom: 8 }}>
          <span className="muted">
            {page ? `${page.total} expenses · ` : ''}
            {page && <Money paise={page.totalPaise} />}
          </span>
          <span className="spacer" />
          {admin && selected.size > 0 && <button onClick={approveSelected}>Approve {selected.size} selected</button>}
        </div>
        {page && page.items.length === 0 ? (
          <Empty>No expenses match these filters.</Empty>
        ) : (
          <table>
            <thead>
              <tr>
                {admin && <th style={{ width: 28 }} />}
                <th>Date</th>
                <th>Merchant</th>
                {admin && <th>Person</th>}
                <th>Category</th>
                <th>Status</th>
                <th className="num">Amount</th>
              </tr>
            </thead>
            <tbody>
              {page?.items.map((e) => (
                <tr key={e.id} className="clickable" onClick={() => router.push(`/expenses/${e.id}`)}>
                  {admin && (
                    <td onClick={(ev) => ev.stopPropagation()}>
                      {selectable(e) && (
                        <input
                          type="checkbox"
                          checked={selected.has(e.id)}
                          onChange={(ev) =>
                            setSelected((s) => {
                              const n = new Set(s);
                              if (ev.target.checked) n.add(e.id);
                              else n.delete(e.id);
                              return n;
                            })
                          }
                        />
                      )}
                    </td>
                  )}
                  <td className="muted">{formatDate(e.spent_on)}</td>
                  <td>
                    <Link href={`/expenses/${e.id}`} onClick={(ev) => ev.stopPropagation()}>
                      {e.merchant}
                    </Link>{' '}
                    {e.source !== 'app' && <span className="tag">{e.source}</span>}
                    {e.description && <div className="muted small">{e.description}</div>}
                  </td>
                  {admin && <td>{e.user_name}</td>}
                  <td>{e.category}</td>
                  <td>
                    <StatusBadge status={e.status} />
                  </td>
                  <td className="num">
                    <Money paise={e.amount_paise} />
                    {e.currency !== 'INR' && (
                      <div className="muted small">
                        {e.original_amount} {e.currency}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {page?.nextCursor && (
          <div className="row" style={{ marginTop: 12 }}>
            <span className="muted small">
              Showing {page.items.length} of {page.total}
            </span>
            <span className="spacer" />
            <button className="secondary" onClick={loadMore}>
              Load more
            </button>
          </div>
        )}
      </section>
    </>
  );
}

export default function Page() {
  return (
    <Suspense>
      <ExpensesPage />
    </Suspense>
  );
}
