import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Point the app at a fresh temporary database. Import this before any src module. */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerly-test-'));
process.env.DATABASE_PATH = path.join(dir, 'test.db');
process.env.LOG_LEVEL = 'warn';
process.env.ASSISTANT_DISABLE_OLLAMA = '1';

const { db } = await import('../src/lib/db');

export { db };

export function seedTeam() {
  db.exec(`
    INSERT INTO teams (id, name) VALUES (1, 'Test Co'), (2, 'Other Co');
    INSERT INTO users (id, name, email) VALUES
      (1, 'Owner One', 'owner@test.co'),
      (2, 'Admin Two', 'admin@test.co'),
      (3, 'Member Three', 'member3@test.co'),
      (4, 'Member Four', 'member4@test.co'),
      (5, 'Outsider', 'out@other.co');
    INSERT INTO team_members (user_id, team_id, role) VALUES
      (1, 1, 'owner'), (2, 1, 'admin'), (3, 1, 'member'), (4, 1, 'member'), (5, 2, 'owner');
    INSERT INTO wallets (user_id, balance_paise) VALUES (1, 0), (2, 0), (3, 500000), (4, 0), (5, 0);
    INSERT INTO bank_accounts (user_id, holder_name, account_last4, ifsc) VALUES (3, 'Member Three', '1111', 'HDFC0001234');
  `);
}

export const members = {
  owner: { userId: 1, teamId: 1, role: 'owner' as const, name: 'Owner One', email: 'owner@test.co' },
  admin: { userId: 2, teamId: 1, role: 'admin' as const, name: 'Admin Two', email: 'admin@test.co' },
  m3: { userId: 3, teamId: 1, role: 'member' as const, name: 'Member Three', email: 'member3@test.co' },
  m4: { userId: 4, teamId: 1, role: 'member' as const, name: 'Member Four', email: 'member4@test.co' },
  outsider: { userId: 5, teamId: 2, role: 'owner' as const, name: 'Outsider', email: 'out@other.co' },
};

export function daysAgo(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}
