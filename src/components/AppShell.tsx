'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, post } from '@/lib/client/api';
import type { Role } from '@/lib/core/constants';

export interface Me {
  userId: number;
  teamId: number;
  role: Role;
  name: string;
  email: string;
  team?: string;
}

interface SessionUser {
  id: number;
  name: string;
  email: string;
  role: Role;
  team: string;
}

const MeContext = createContext<{ me: Me | null; refresh: () => void }>({ me: null, refresh: () => {} });
export const useMe = () => useContext(MeContext);

export function isAdmin(me: Me | null): boolean {
  return me?.role === 'admin' || me?.role === 'owner';
}

const NAV: { href: string; label: string; ownerOnly?: boolean }[] = [
  { href: '/', label: 'Dashboard' },
  { href: '/assistant', label: 'Assistant' },
  { href: '/expenses', label: 'Expenses' },
  { href: '/payments', label: 'Payments' },
  { href: '/wallet', label: 'Wallet' },
  { href: '/budgets', label: 'Budgets' },
  { href: '/reports', label: 'Reports' },
  { href: '/recurring', label: 'Recurring' },
  { href: '/team', label: 'Team' },
  { href: '/employees', label: 'Employees', ownerOnly: true },
];

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [users, setUsers] = useState<SessionUser[]>([]);
  const [unread, setUnread] = useState(0);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    api<{ me: Me | null; users: SessionUser[] }>('/api/session').then((s) => {
      setMe(s.me);
      setUsers(s.users);
      setLoaded(true);
    });
  }, []);

  useEffect(refresh, [refresh]);

  useEffect(() => {
    if (!me) return;
    const load = () => api<{ unread: number }>('/api/notifications').then((n) => setUnread(n.unread)).catch(() => {});
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [me, pathname]);

  async function switchUser(id: string) {
    await post('/api/session', { userId: Number(id) });
    refresh();
    router.refresh();
    window.location.href = '/';
  }

  if (pathname?.startsWith('/join')) return <>{children}</>;

  return (
    <MeContext.Provider value={{ me, refresh }}>
      <div className="shell">
        <nav className="sidebar">
          <div className="brand">Ledgerly</div>
          {NAV.filter((item) => !item.ownerOnly || me?.role === 'owner').map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={(item.href === '/' ? pathname === '/' : pathname?.startsWith(item.href)) ? 'active' : ''}
            >
              {item.label}
              {item.href === '/' && unread > 0 && <span className="badge-count">{unread}</span>}
            </Link>
          ))}
          <div className="who">
            {me ? (
              <>
                <div style={{ color: '#fff' }}>{me.name}</div>
                <div>
                  {me.team} · {me.role}
                </div>
              </>
            ) : (
              <div>Not signed in</div>
            )}
            <select value={me?.userId ?? ''} onChange={(e) => switchUser(e.target.value)}>
              <option value="" disabled>
                Switch user…
              </option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.team}, {u.role})
                </option>
              ))}
            </select>
          </div>
        </nav>
        <main>
          {!loaded ? <p className="muted">Loading…</p> : me ? children : <p className="muted">Pick a user in the sidebar to get started.</p>}
        </main>
      </div>
    </MeContext.Provider>
  );
}
