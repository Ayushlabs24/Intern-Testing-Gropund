'use client';

import { useEffect, useState } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import { ErrorBox, Money, MonthPicker, Stat } from '@/components/ui';
import { api, qs } from '@/lib/client/api';
import { thisMonth } from '@/lib/client/format';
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

function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

export default function ReportsPage() {
  const { me } = useMe();
  const [month, setMonth] = useState(thisMonth());
  const [range, setRange] = useState(() => monthRange(thisMonth()));
  const [monthly, setMonthly] = useState<Monthly | null>(null);
  const [top, setTop] = useState<Top[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [trend, setTrend] = useState<TrendRow[]>([]);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    Promise.all([
      api<Monthly>(`/api/reports/monthly${qs({ month })}`),
      api<MemberRow[]>(`/api/reports/members${qs({ month })}`),
      api<TrendRow[]>(`/api/reports/trend${qs({ month })}`),
    ])
      .then(([m, mem, t]) => {
        setMonthly(m);
        setMembers(mem);
        setTrend(t);
      })
      .catch(setError);
  }, [month]);

  useEffect(() => {
    api<Top[]>(`/api/reports/top-categories${qs({ ...range, limit: 5 })}`).then(setTop).catch(setError);
  }, [range]);

  const maxTrend = Math.max(1, ...trend.map((t) => t.totalPaise));

  return (
    <>
      <div className="page-head">
        <h1>Reports</h1>
        <MonthPicker
          value={month}
          onChange={(m) => {
            setMonth(m);
            setRange(monthRange(m));
          }}
        />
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
