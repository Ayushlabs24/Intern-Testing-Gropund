import type { ReactNode } from 'react';
import AppShell from '@/components/AppShell';
import './globals.css';

export const metadata = {
  title: 'Ledgerly',
  description: 'Team expense claims, approvals, reimbursement wallets, budgets and reports',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
