'use client';

import { useEffect, useState } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import { Empty, ErrorBox, Money, MonthPicker, Stat } from '@/components/ui';
import { api, fetchWithRetry, qs } from '@/lib/client/api';
import { formatINRCompact } from '@/lib/core/money';

interface Monthly {
  month: string;
  scope: 'team' | 'me';
  totalPaise: number;
  count: number;
  byCategory: { category: string; totalPaise: number; count: number }[];
  pending: { count: number; totalPaise: number };
}
interface Top { category: string; total: string; count: number; people: number }
interface MemberRow { userId: number; name: string; count: number; totalPaise: number }
interface TrendRow { month: string; totalPaise: number; count: number }
interface YearOverYearRow {
  category: string;
  previousPaise: number;
  currentPaise: number;
  changePaise: number;
  percentageChange: number | 'new';
}
interface YearOverYearReport {
  month: string;
  previousMonth: string;
  categories: YearOverYearRow[];
  total: Omit<YearOverYearRow, 'category'>;
}

function percentageLabel(value: number | 'new') {
  if (value === 'new') return 'new';
  const amount = Number.isInteger(value) ? String(Math.abs(value)) : Math.abs(value).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return `${value > 0 ? '+' : value < 0 ? '-' : ''}${amount}%`;
}

function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

export default function ReportsPage() {
  const { me } = useMe();
  const [month, setMonth] = useState<string | null>(null);
  const [range, setRange] = useState({ from: '', to: '' });
  const [monthly, setMonthly] = useState<Monthly | null>(null);
  const [top, setTop] = useState<Top[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [trend, setTrend] = useState<TrendRow[]>([]);
  const [yearOverYear, setYearOverYear] = useState<YearOverYearReport | null>(null);
  const [yearOverYearLoading, setYearOverYearLoading] = useState(false);
  const [yearOverYearError, setYearOverYearError] = useState<{ month: string; error: unknown } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const monthQuery = month === null ? '' : qs({ month });
    Promise.all([
      api<Monthly>(`/api/reports/monthly${monthQuery}`),
      api<MemberRow[]>(`/api/reports/members${monthQuery}`),
      api<TrendRow[]>(`/api/reports/trend${monthQuery}`),
    ])
      .then(([m, mem, t]) => {
        setMonthly(m);
        setMembers(mem);
        setTrend(t);
        if (month === null) {
          setMonth(m.month);
          setRange(monthRange(m.month));
        }
      })
      .catch(setError);
  }, [month]);

  useEffect(() => {
    if (month === null) return;
    const controller = new AbortController();
    let active = true;
    setYearOverYear(null);
    setYearOverYearError(null);
    setYearOverYearLoading(true);

    api<YearOverYearReport>(`/api/reports/yoy${qs({ month })}`, { signal: controller.signal })
      .then((result) => { if (active) setYearOverYear(result); })
      .catch((err) => { if (active && !controller.signal.aborted) setYearOverYearError({ month, error: err }); })
      .finally(() => { if (active) setYearOverYearLoading(false); });

    return () => {
      active = false;
      controller.abort();
    };
  }, [month]);

  useEffect(() => {
    if (!range.from || !range.to) return;
    api<Top[]>(`/api/reports/top-categories${qs({ ...range, limit: 5 })}`).then(setTop).catch(setError);
  }, [range]);

  async function exportCsv() {
    if (month === null) return;
    setError(null);
    setExporting(true);
    try {
      const response = await fetchWithRetry(`/api/reports/export${qs({ month })}`);
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? `CSV download failed (${response.status})`);
      }

      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = `ledgerly-report-${month}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (err) {
      setError(err);
    } finally {
      setExporting(false);
    }
  }

  const maxTrend = Math.max(1, ...trend.map((t) => t.totalPaise));
  const currentYearOverYear = yearOverYear?.month === month ? yearOverYear : null;
  const currentYearOverYearError = yearOverYearError?.month === month ? yearOverYearError.error : null;
  const comparisonLoading = month === null || yearOverYearLoading || (!currentYearOverYear && !currentYearOverYearError);

  return (
    <>
      <div className="page-head">
        <h1>Reports</h1>
        <button className="ghost" onClick={exportCsv} disabled={month === null || exporting}>
          {exporting ? 'Preparing CSV…' : 'Export CSV'}
        </button>
        {month !== null && (
          <MonthPicker
            value={month}
            onChange={(m) => {
              setMonth(m);
              setRange(monthRange(m));
            }}
          />
        )}
      </div>
      <ErrorBox error={error} />

      <div className="grid grid-3">
        <Stat label={monthly?.scope === 'team' ? 'Team spend' : 'My spend'} value={<Money paise={monthly?.totalPaise} />} sub={`${monthly?.count ?? 0} approved claims`} />
        <Stat label="Pending approval" value={<Money paise={monthly?.pending.totalPaise} />} sub={`${monthly?.pending.count ?? 0} claims`} />
        <Stat
          label="Biggest category"
          value={monthly?.byCategory[0]?.category ?? '—'}
          sub={monthly?.byCategory[0] ? <Money paise={monthly.byCategory[0].totalPaise} /> : undefined}
        />
      </div>

      <div className="grid grid-2" style={{ marginTop: 16 }}>
        <section className="card">
          <h2>By category</h2>
          <table>
            <thead>
              <tr>
                <th>Category</th>
                <th className="num">Claims</th>
                <th className="num">Total</th>
                <th className="num">Share</th>
              </tr>
            </thead>
            <tbody>
              {monthly?.byCategory.map((c) => (
                <tr key={c.category}>
                  <td>{c.category}</td>
                  <td className="num">{c.count}</td>
                  <td className="num"><Money paise={c.totalPaise} /></td>
                  <td className="num muted">{monthly.totalPaise ? Math.round((c.totalPaise / monthly.totalPaise) * 100) : 0}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="card">
          <h2>Year over year</h2>
          <p className="muted small">
            {currentYearOverYear ? `${currentYearOverYear.month} compared with ${currentYearOverYear.previousMonth}` : 'Same calendar month as last year'}
          </p>
          {comparisonLoading ? <Empty>Loading comparison…</Empty> : currentYearOverYearError ? <ErrorBox error={currentYearOverYearError} /> : currentYearOverYear && (
            <table>
              <thead>
                <tr>
                  <th>Category</th>
                  <th className="num">Previous year</th>
                  <th className="num">Selected year</th>
                  <th className="num">Change</th>
                  <th className="num">Change %</th>
                </tr>
              </thead>
              <tbody>
                {currentYearOverYear.categories.length === 0 ? (
                  <tr><td colSpan={5} className="muted">No approved or reimbursed spending in either month.</td></tr>
                ) : currentYearOverYear.categories.map((row) => (
                  <tr key={row.category}>
                    <td>{row.category}</td>
                    <td className="num"><Money paise={row.previousPaise} /></td>
                    <td className="num"><Money paise={row.currentPaise} /></td>
                    <td className="num">{row.changePaise > 0 ? '+' : row.changePaise < 0 ? '−' : ''}<Money paise={Math.abs(row.changePaise)} /></td>
                    <td className="num">{percentageLabel(row.percentageChange)}</td>
                  </tr>
                ))}
                <tr>
                  <th>Total</th>
                  <th className="num"><Money paise={currentYearOverYear.total.previousPaise} /></th>
                  <th className="num"><Money paise={currentYearOverYear.total.currentPaise} /></th>
                  <th className="num">{currentYearOverYear.total.changePaise > 0 ? '+' : currentYearOverYear.total.changePaise < 0 ? '−' : ''}<Money paise={Math.abs(currentYearOverYear.total.changePaise)} /></th>
                  <th className="num">{percentageLabel(currentYearOverYear.total.percentageChange)}</th>
                </tr>
              </tbody>
            </table>
          )}
        </section>

        <section className="card">
          <div className="row" style={{ marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Top categories</h2>
            <span className="spacer" />
            <input type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
            <input type="date" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
          </div>
          <ol style={{ paddingLeft: 18, margin: 0 }}>
            {top.map((t) => (
              <li key={t.category} style={{ padding: '6px 0' }}>
                <div className="row">
                  <strong>{t.category}</strong>
                  <span className="spacer" />₹{Number(t.total).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                </div>
                <div className="muted small">
                  {t.count} claims · {t.people} {t.people === 1 ? 'person' : 'people'}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="card">
          <h2>Last 6 months</h2>
          <div className="trend">
            {trend.map((t) => (
              <div className="col" key={t.month}>
                <span className="small muted">{formatINRCompact(t.totalPaise)}</span>
                <span className="b" style={{ height: `${(t.totalPaise / maxTrend) * 100}%` }} />
                <span className="small">{t.month.slice(5)}</span>
              </div>
            ))}
          </div>
        </section>

        {isAdmin(me) && (
          <section className="card">
            <h2>By person</h2>
            <table>
              <tbody>
                {members.map((m) => (
                  <tr key={m.userId}>
                    <td>{m.name}</td>
                    <td className="num muted">{m.count} claims</td>
                    <td className="num"><Money paise={m.totalPaise} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </div>
    </>
  );
}
