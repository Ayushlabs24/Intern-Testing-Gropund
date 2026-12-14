'use client';

import type { ReactNode } from 'react';
import { formatINR } from '@/lib/core/money';
import { STATUS_LABEL } from '@/lib/expenses/workflow';
import type { ExpenseStatus } from '@/lib/expenses/types';
import { ApiError } from '@/lib/client/api';

export function Money({ paise, className }: { paise: number | null | undefined; className?: string }) {
  return <span className={className}>{paise === null || paise === undefined ? '—' : formatINR(paise)}</span>;
}

export function StatusBadge({ status }: { status: ExpenseStatus }) {
  return <span className={`status ${status}`}>{STATUS_LABEL[status]}</span>;
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="card stat">
      <h2>{label}</h2>
      <div className="value">{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
}

export function ProgressBar({ percent, state }: { percent: number; state?: 'ok' | 'warning' | 'over' }) {
  return (
    <div className={`bar ${state ?? ''}`}>
      <span style={{ width: `${Math.min(100, Math.max(0, percent))}%` }} />
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  const details = error instanceof ApiError && Array.isArray(error.details) ? (error.details as string[]) : [];
  return (
    <div className="alert error">
      {message}
      {details.length > 0 && (
        <ul>
          {details.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="muted" style={{ padding: '12px 0' }}>{children}</p>;
}

export function MonthPicker({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  return <input type="month" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />;
}
