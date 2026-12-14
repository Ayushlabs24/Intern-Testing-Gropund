'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { isAdmin, useMe } from '@/components/AppShell';
import { ErrorBox, Money } from '@/components/ui';
import { api, del, patch, post, qs } from '@/lib/client/api';
import { formatDate, formatDateTime } from '@/lib/client/format';
import { ROLES, type Role } from '@/lib/core/constants';
import type { LedgerEntry } from '@/lib/wallet/repo';
import type { TeamMemberRow } from '@/lib/teams/service';

interface TeamData {
  team: { id: number; name: string };
  members: (Omit<TeamMemberRow, 'balancePaise' | 'pendingClaims'> & { balancePaise: number | null; pendingClaims: number | null })[];
  invites: { id: number; email: string; role: Role; expires_at: string; invited_by_name: string }[];
}

export default function TeamPage() {
  const { me } = useMe();
  const [data, setData] = useState<TeamData | null>(null);
  const [viewing, setViewing] = useState<{ userId: number; name: string; entries: LedgerEntry[] } | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(() => {
    api<TeamData>('/api/team').then(setData).catch(setError);
  }, []);
  useEffect(load, [load]);

  async function invite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const f = new FormData(formEl);
    setError(null);
    try {
      const res = await post<{ link: string }>('/api/team/invites', { email: f.get('email'), role: f.get('role') });
      setInviteLink(`${window.location.origin}${res.link}`);
      formEl.reset();
      load();
    } catch (err) {
      setError(err);
    }
  }

  async function topUp(userId: number) {
    const amount = window.prompt('Amount to advance (₹)');
    if (!amount) return;
    try {
      await post('/api/wallet/topup', { userId, amount, memo: 'Petty cash advance' });
      load();
    } catch (err) {
      setError(err);
    }
  }

  async function viewLedger(userId: number, name: string) {
    try {
      const res = await api<{ ledger: { items: LedgerEntry[] } }>(`/api/wallets/${userId}/ledger${qs({ teamId: data?.team.id })}`);
      setViewing({ userId, name, entries: res.ledger.items });
    } catch (err) {
      setError(err);
    }
  }

  if (!data || !me) return <ErrorBox error={error} />;
  const admin = isAdmin(me);

  return (
    <>
      <div className="page-head">
        <h1>{data.team.name}</h1>
      </div>
      <ErrorBox error={error} />

      <section className="card" style={{ marginBottom: 16 }}>
        <h2>Members</h2>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Joined</th>
              {admin && <th className="num">Pending claims</th>}
              {admin && <th className="num">Wallet</th>}
              {admin && <th />}
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.userId}>
                <td>
                  {m.name}
                  <div className="muted small">{m.email}</div>
                </td>
                <td>
                  {me.role === 'owner' && m.userId !== me.userId ? (
                    <select value={m.role} onChange={(e) => patch(`/api/team/members/${m.userId}`, { role: e.target.value }).then(load).catch(setError)}>
                      {ROLES.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  ) : (
                    m.role
                  )}
                </td>
                <td className="muted">{formatDate(m.joinedAt.slice(0, 10))}</td>
                {admin && <td className="num">{m.pendingClaims}</td>}
                {admin && (
                  <td className="num">
                    <Money paise={m.balancePaise} />
                  </td>
                )}
                {admin && (
                  <td className="right">
                    <div className="row" style={{ justifyContent: 'flex-end' }}>
                      <button className="ghost small" onClick={() => viewLedger(m.userId, m.name)}>
                        Ledger
                      </button>
                      {m.userId !== me.userId && (
                        <button className="ghost small" onClick={() => topUp(m.userId)}>
                          Advance
                        </button>
                      )}
                      {me.role === 'owner' && m.userId !== me.userId && m.role !== 'owner' && (
                        <button className="ghost small" onClick={() => del(`/api/team/members/${m.userId}`).then(load).catch(setError)}>
                          Remove
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {viewing && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="row">
            <h2 style={{ margin: 0 }}>Ledger · {viewing.name}</h2>
            <span className="spacer" />
            <button className="ghost" onClick={() => setViewing(null)}>
              Close
            </button>
          </div>
          <table>
            <tbody>
              {viewing.entries.map((l) => (
                <tr key={l.id}>
                  <td className="muted">{formatDateTime(l.created_at)}</td>
                  <td>{l.memo}</td>
                  <td className="num"><Money paise={l.amount_paise} /></td>
                  <td className="num muted"><Money paise={l.balance_after} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {admin && (
        <div className="grid grid-2">
          <section className="card">
            <h2>Invite someone</h2>
            <form className="form-grid" onSubmit={invite}>
              <label>
                Email
                <input name="email" type="email" required />
              </label>
              <label>
                Role
                <select name="role">
                  <option value="member">member</option>
                  {me.role === 'owner' && <option value="admin">admin</option>}
                </select>
              </label>
              <div className="full">
                <button>Create invite link</button>
              </div>
            </form>
            {inviteLink && (
              <div className="alert success" style={{ marginTop: 10, wordBreak: 'break-all' }}>
                Share this link: {inviteLink}
              </div>
            )}
          </section>
          <section className="card">
            <h2>Pending invites</h2>
            <table>
              <tbody>
                {data.invites.map((i) => (
                  <tr key={i.id}>
                    <td>{i.email}</td>
                    <td>{i.role}</td>
                    <td className="muted small">expires {formatDate(i.expires_at.slice(0, 10))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      )}
    </>
  );
}
