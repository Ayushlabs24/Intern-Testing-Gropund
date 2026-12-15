'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useMe } from '@/components/AppShell';
import { ErrorBox, Money, MonthPicker, Stat } from '@/components/ui';
import { api, post, qs } from '@/lib/client/api';
import { formatDateTime, thisMonth } from '@/lib/client/format';
import type { BankAccount } from '@/lib/wallet/bank';
import type { LedgerEntry } from '@/lib/wallet/repo';

interface WalletData {
  balancePaise: number;
  ledger: { items: LedgerEntry[]; nextCursor: string | null };
}

interface Statement {
  month: string;
  opening: number;
  credits: number;
  debits: number;
  closing: number;
}

const KIND_LABEL: Record<LedgerEntry['kind'], string> = {
  topup: 'Petty cash',
  reimbursement: 'Reimbursement',
  transfer_in: 'Received',
  transfer_out: 'Sent',
  withdrawal: 'Withdrawal',
  adjustment: 'Adjustment',
};

export default function WalletPage() {
  const { me } = useMe();
  const [data, setData] = useState<WalletData | null>(null);
  const [accounts, setAccounts] = useState<BankAccount[]>([]);
  const [month, setMonth] = useState(thisMonth());
  const [stmt, setStmt] = useState<Statement | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(() => {
    api<WalletData>('/api/wallet').then(setData).catch(setError);
    api<BankAccount[]>('/api/wallet/bank-accounts').then(setAccounts).catch(setError);
  }, []);

  useEffect(load, [load]);
  useEffect(() => {
    api<Statement>(`/api/wallet/statement${qs({ month })}`).then(setStmt).catch(setError);
  }, [month, data?.balancePaise]);

  async function loadMore() {
    if (!data?.ledger.nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await api<WalletData>(`/api/wallet${qs({ cursor: data.ledger.nextCursor })}`);
      setData((prev) =>
        prev
          ? { ...next, ledger: { items: [...prev.ledger.items, ...next.ledger.items], nextCursor: next.ledger.nextCursor } }
          : next,
      );
    } catch (err) {
      setError(err);
    } finally {
      setLoadingMore(false);
    }
  }

  function formHandler(path: string, build: (f: FormData) => unknown, done: string) {
    return async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const formEl = e.currentTarget;
      setError(null);
      setFlash(null);
      try {
        await post(path, build(new FormData(formEl)));
        formEl.reset();
        setFlash(done);
        load();
      } catch (err) {
        setError(err);
      }
    };
  }

  if (!me) return null;

  return (
    <>
      <div className="page-head">
        <h1>Wallet</h1>
      </div>
      <ErrorBox error={error} />
      {flash && <div className="alert success" style={{ marginBottom: 12 }}>{flash}</div>}

      <div className="grid grid-4">
        <Stat label="Balance" value={<Money paise={data?.balancePaise} />} />
        <Stat label={`Opening · ${month}`} value={<Money paise={stmt?.opening} />} />
        <Stat label="Money in" value={<Money paise={stmt?.credits} />} />
        <Stat label="Money out" value={<Money paise={stmt?.debits} />} sub={<MonthPicker value={month} onChange={setMonth} />} />
      </div>

      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <section className="card">
          <h2>Send to a teammate</h2>
          <form
            className="form-grid"
            onSubmit={formHandler(
              '/api/wallet/transfer',
              (f) => ({ toEmail: f.get('toEmail'), amount: f.get('amount'), memo: f.get('memo') }),
              'Transfer sent',
            )}
          >
            <label>
              Teammate email
              <input name="toEmail" type="email" required />
            </label>
            <label>
              Amount (₹)
              <input name="amount" inputMode="decimal" required placeholder="1,250.00" />
            </label>
            <label className="full">
              Memo
              <input name="memo" maxLength={140} placeholder="Optional" />
            </label>
            <div className="full">
              <button>Send</button>
            </div>
          </form>
        </section>

        <section className="card">
          <h2>Withdraw to bank</h2>
          {accounts.length === 0 ? (
            <form
              key="add-bank"
              className="form-grid"
              onSubmit={formHandler(
                '/api/wallet/bank-accounts',
                (f) => ({ holderName: f.get('holderName'), accountNumber: f.get('accountNumber'), ifsc: f.get('ifsc') }),
                'Bank account added',
              )}
            >
              <label className="full">
                Account holder
                <input name="holderName" required defaultValue={me.name} />
              </label>
              <label>
                Account number
                <input name="accountNumber" required inputMode="numeric" />
              </label>
              <label>
                IFSC
                <input name="ifsc" required placeholder="HDFC0001234" />
              </label>
              <div className="full">
                <button>Add bank account</button>
              </div>
            </form>
          ) : (
            <form
              key="withdraw"
              className="form-grid"
              onSubmit={formHandler(
                '/api/wallet/withdraw',
                (f) => ({ amount: f.get('amount'), bankAccountId: Number(f.get('bankAccountId')) }),
                'Withdrawal started. It usually reaches your bank within one working day.',
              )}
            >
              <label>
                Amount (₹)
                <input name="amount" inputMode="decimal" required />
              </label>
              <label>
                To account
                <select name="bankAccountId">
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.ifsc} ••{a.account_last4}
                    </option>
                  ))}
                </select>
              </label>
              <div className="full">
                <button>Withdraw</button>
              </div>
            </form>
          )}
        </section>
      </div>

      <section className="card" style={{ marginTop: 16 }}>
        <h2>Ledger</h2>
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Type</th>
              <th>Details</th>
              <th className="num">Amount</th>
              <th className="num">Balance</th>
            </tr>
          </thead>
          <tbody>
            {data?.ledger.items.map((l) => (
              <tr key={l.id}>
                <td className="muted">{formatDateTime(l.created_at)}</td>
                <td>{KIND_LABEL[l.kind]}</td>
                <td>
                  {l.memo}
                  {l.created_by_name && l.created_by !== me.userId && <div className="muted small">by {l.created_by_name}</div>}
                </td>
                <td className="num" style={{ color: l.amount_paise < 0 ? 'var(--danger)' : 'var(--ok)' }}>
                  {l.amount_paise > 0 ? '+' : ''}
                  <Money paise={l.amount_paise} />
                </td>
                <td className="num">
                  <Money paise={l.balance_after} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data?.ledger.nextCursor && (
          <button className="secondary" style={{ marginTop: 12 }} disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? 'Loading…' : 'Load more'}
          </button>
        )}
      </section>
    </>
  );
}
