/**
 * Resets the database to a realistic demo state.
 *   npm run seed
 * Restart `npm run dev` afterwards so no in-memory state is left over.
 */
import { applySchema, db } from '../src/lib/db';

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
  .all() as { name: string }[];
db.pragma('foreign_keys = OFF');
for (const { name } of tables) db.exec(`DROP TABLE IF EXISTS "${name}"`);
db.pragma('foreign_keys = ON');
applySchema(db);

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------
const teams = [
  [1, 'Acme Studio'],
  [2, 'Northwind Labs'],
] as const;

const people = [
  // id, name, email, team, role
  [1, 'Aarav Mehta', 'aarav@acme.test', 1, 'owner'],
  [2, 'Diya Sharma', 'diya@acme.test', 1, 'admin'],
  [3, 'Kabir Rao', 'kabir@acme.test', 1, 'member'],
  [4, 'Meera Nair', 'meera@acme.test', 1, 'member'],
  [5, 'Arjun Das', 'arjun@acme.test', 1, 'member'],
  [6, 'Rohan Iyer', 'rohan@northwind.test', 2, 'owner'],
  [7, 'Sana Khan', 'sana@northwind.test', 2, 'admin'],
  [8, 'Vikram Joshi', 'vikram@northwind.test', 2, 'member'],
] as const;

const approverFor = (userId: number): number => {
  const p = people.find((x) => x[0] === userId)!;
  if (p[3] === 1) return userId === 2 ? 1 : 2; // Diya approves Acme, Aarav approves Diya
  return userId === 7 ? 6 : 7;
};
const teamOf = (userId: number) => people.find((x) => x[0] === userId)![3];

// ---------------------------------------------------------------------------
// Expenses
// ---------------------------------------------------------------------------
type Status = 'draft' | 'submitted' | 'approved' | 'rejected' | 'reimbursed';
interface Seed {
  user: number;
  rupees: number;
  category: string;
  merchant: string;
  spentOn: string;
  status: Status;
  description?: string;
  currency?: string;
  original?: number;
  fx?: number;
  createdAt?: string; // defaults to the morning after spentOn
  note?: string;
}

const NOW = '2026-12-14T05:00:00.000Z';
const clampToNow = (iso: string) => (iso > NOW ? NOW : iso);
const plusHours = (iso: string, h: number) => clampToNow(new Date(new Date(iso).getTime() + h * 3_600_000).toISOString());
const morningAfter = (date: string) => {
  const d = new Date(`${date}T04:30:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return clampToNow(d.toISOString());
};

const expenses: Seed[] = [
  // ===== Acme · December (approved / reimbursed) =====
  { user: 3, rupees: 18450, category: 'Travel', merchant: 'IndiGo', description: 'BLR → BOM client visit', spentOn: '2026-12-03', status: 'approved' },
  { user: 5, rupees: 2780, category: 'Travel', merchant: 'Uber', description: 'Client meetings, week 1', spentOn: '2026-12-05', status: 'reimbursed' },
  { user: 4, rupees: 1350, category: 'Travel', merchant: 'IRCTC', description: 'Mumbai → Pune', spentOn: '2026-12-02', status: 'reimbursed' },
  { user: 2, rupees: 22650, category: 'Travel', merchant: 'Vistara', description: 'Delhi offsite', spentOn: '2026-12-08', status: 'approved' },
  { user: 3, rupees: 18400, category: 'Lodging', merchant: 'Taj Lands End', description: '2 nights, client visit', spentOn: '2026-12-04', status: 'approved' },
  { user: 5, rupees: 4150, category: 'Software', merchant: 'GitHub', description: 'Team plan', spentOn: '2026-12-01', status: 'reimbursed' },
  { user: 2, rupees: 8200, category: 'Software', merchant: 'Figma', description: 'Annual seats (share)', spentOn: '2026-12-06', status: 'approved' },
  { user: 3, rupees: 3200, category: 'Food', merchant: 'Toit', description: 'Team dinner after launch', spentOn: '2026-12-03', status: 'reimbursed' },
  { user: 4, rupees: 2450, category: 'Food', merchant: 'Smoke House Deli', description: 'Client lunch', spentOn: '2026-12-09', status: 'approved' },
  { user: 5, rupees: 1350, category: 'Food', merchant: 'BigBasket', description: 'Office snacks', spentOn: '2026-12-10', status: 'approved' },
  { user: 2, rupees: 1500, category: 'Food', merchant: 'Truffles', description: 'Interview lunch', spentOn: '2026-12-11', status: 'approved' },
  { user: 4, rupees: 6200, category: 'Office', merchant: 'Croma', description: '24" monitor', spentOn: '2026-12-07', status: 'reimbursed' },
  { user: 3, rupees: 3400, category: 'Travel', merchant: 'Ola', description: 'Airport drop, late flight', spentOn: '2026-11-28', createdAt: '2026-12-02T06:10:00.000Z', status: 'approved' },
  { user: 4, rupees: 2100, category: 'Office', merchant: 'Amazon', description: 'Keyboard + mouse', spentOn: '2026-11-29', createdAt: '2026-12-01T09:40:00.000Z', status: 'reimbursed' },

  // ===== Acme · awaiting approval =====
  { user: 4, rupees: 1500, category: 'Food', merchant: 'Bombay Canteen', description: 'Team lunch, sprint demo', spentOn: '2026-12-12', status: 'submitted' },
  { user: 3, rupees: 900, category: 'Office', merchant: 'WeWork', description: 'Day pass, Pune', spentOn: '2026-12-04', createdAt: '2026-12-05T06:10:00.000Z', status: 'submitted' },
  { user: 5, rupees: 3499, category: 'Training', merchant: 'Udemy', description: 'Kubernetes course', spentOn: '2026-12-11', status: 'submitted' },
  { user: 3, rupees: 6800, category: 'Lodging', merchant: 'Lemon Tree', description: 'Pune, 1 night', spentOn: '2026-12-12', status: 'submitted' },
  { user: 4, rupees: 1682.4, original: 20, currency: 'USD', fx: 84.12, category: 'Software', merchant: 'Notion', description: 'Plus plan', spentOn: '2026-12-09', status: 'submitted' },

  // ===== Acme · drafts and rejected =====
  { user: 3, rupees: 450, category: 'Food', merchant: 'Chai Point', spentOn: '2026-12-13', status: 'draft' },
  { user: 5, rupees: 12999, category: 'Office', merchant: 'Apple Store', description: 'AirPods for calls', spentOn: '2026-12-06', status: 'rejected', note: 'Personal device, not reimbursable' },

  // ===== Northwind =====
  { user: 8, rupees: 2300, category: 'Travel', merchant: 'Rapido', spentOn: '2026-12-04', status: 'reimbursed' },
  { user: 8, rupees: 15800, category: 'Lodging', merchant: 'Marriott', description: 'Hyderabad conference', spentOn: '2026-12-08', status: 'approved' },
  { user: 7, rupees: 5400, category: 'Software', merchant: 'Atlassian', spentOn: '2026-12-02', status: 'approved' },
  { user: 8, rupees: 1250, category: 'Food', merchant: 'Swiggy', description: 'Late night deploy', spentOn: '2026-12-11', status: 'submitted' },
];

// Older history: deterministic pseudo-random claims for Sep–Nov, all paid out.
let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];
const MERCHANTS: Record<string, string[]> = {
  Travel: ['Uber', 'Ola', 'IndiGo', 'IRCTC', 'Rapido', 'Air India'],
  Lodging: ['OYO', 'Lemon Tree', 'Taj', 'ibis', 'Treebo'],
  Food: ['Swiggy', 'Zomato', 'Third Wave Coffee', 'Haldiram’s', 'Chai Point'],
  Office: ['Amazon', 'Croma', 'Staples', 'IKEA'],
  Software: ['GitHub', 'Figma', 'Slack', 'Notion', 'AWS'],
  Utilities: ['Airtel', 'Jio', 'ACT Fibernet'],
  Training: ['Udemy', 'Coursera', 'O’Reilly'],
};
const RANGE: Record<string, [number, number]> = {
  Travel: [300, 14000], Lodging: [2500, 12000], Food: [200, 2400], Office: [500, 9000],
  Software: [800, 6000], Utilities: [500, 2000], Training: [1500, 8000],
};
for (const month of ['2026-09', '2026-10', '2026-11']) {
  for (const user of [2, 3, 4, 5, 7, 8]) {
    const n = 3 + Math.floor(rand() * 4);
    for (let i = 0; i < n; i++) {
      const category = pick(Object.keys(MERCHANTS));
      const [lo, hi] = RANGE[category];
      const day = String(1 + Math.floor(rand() * 27)).padStart(2, '0');
      expenses.push({
        user,
        rupees: Math.round(lo + rand() * (hi - lo)),
        category,
        merchant: pick(MERCHANTS[category]),
        spentOn: `${month}-${day}`,
        status: 'reimbursed',
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Write everything
// ---------------------------------------------------------------------------
interface LedgerEvent {
  at: string;
  user: number;
  amount: number;
  kind: string;
  refType?: string;
  refId?: number;
  memo: string;
  by: number | null;
}
const ledger: LedgerEvent[] = [];

db.transaction(() => {
  const insTeam = db.prepare('INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)');
  for (const [id, name] of teams) insTeam.run(id, name, '2026-06-01T05:00:00.000Z');

  const insUser = db.prepare('INSERT INTO users (id, name, email, created_at) VALUES (?, ?, ?, ?)');
  const insMember = db.prepare('INSERT INTO team_members (user_id, team_id, role, joined_at) VALUES (?, ?, ?, ?)');
  const insWallet = db.prepare('INSERT INTO wallets (user_id, balance_paise) VALUES (?, 0)');
  for (const [id, name, email, team, role] of people) {
    const joined = `2026-0${6 + (id % 3)}-0${1 + (id % 8)}T05:00:00.000Z`;
    insUser.run(id, name, email, joined);
    insMember.run(id, team, role, joined);
    insWallet.run(id);
  }

  const insProfile = db.prepare(`
    INSERT INTO employee_profiles (user_id, phone, department, title, employee_code, location, manager_name, emergency_contact, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const profiles: [number, string, string, string, string, string, string, string, string][] = [
    [1, '9876500001', 'Leadership', 'Owner', 'EMP-001', 'Bengaluru', '', 'Ritu Mehta 9876500091', 'Owns finance and approvals'],
    [2, '9876500002', 'Finance', 'Finance admin', 'EMP-002', 'Bengaluru', 'Aarav Mehta', 'Nikhil Sharma 9876500092', 'Reviews claims and budgets'],
    [3, '9876500003', 'Engineering', 'Software engineer', 'EMP-003', 'Bengaluru', 'Diya Sharma', 'Ananya Rao 9876500093', 'Frequent travel for client work'],
    [4, '9876500004', 'Design', 'Product designer', 'EMP-004', 'Pune', 'Diya Sharma', 'Suresh Nair 9876500094', 'Client workshops and tools'],
    [5, '9876500005', 'Engineering', 'QA engineer', 'EMP-005', 'Bengaluru', 'Diya Sharma', 'Leela Das 9876500095', 'Training and device claims'],
    [6, '9876500006', 'Leadership', 'Owner', 'NW-001', 'Hyderabad', '', 'Mehul Iyer 9876500096', 'Northwind owner'],
    [7, '9876500007', 'Finance', 'Finance admin', 'NW-002', 'Hyderabad', 'Rohan Iyer', 'Pooja Khan 9876500097', 'Northwind finance'],
    [8, '9876500008', 'Engineering', 'Backend engineer', 'NW-003', 'Hyderabad', 'Sana Khan', 'Imran Joshi 9876500098', 'Conference travel'],
  ];
  for (const row of profiles) insProfile.run(...row);

  const insSub = db.prepare(`
    INSERT INTO subscriptions (team_id, user_id, name, vendor, cost_paise, currency, billing_cycle, renewal_on, status, notes)
    VALUES (?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?)
  `);
  insSub.run(1, 3, 'GitHub Team', 'GitHub', 450_00, 'monthly', '2026-12-28', 'active', 'Engineering seat');
  insSub.run(1, 4, 'Figma Professional', 'Figma', 1249_00, 'monthly', '2026-12-22', 'active', 'Design seat');
  insSub.run(1, 4, 'Adobe Creative Cloud', 'Adobe', 4299_00, 'monthly', '2026-12-30', 'unused', 'No recent design claims for this tool');
  insSub.run(1, 5, 'Notion Plus', 'Notion', 1682_40, 'monthly', '2026-12-25', 'active', 'QA workspace');
  insSub.run(1, 2, 'Slack Pro', 'Slack', 7200_00, 'yearly', '2027-03-01', 'active', 'Company chat');
  insSub.run(2, 8, 'Vercel Pro', 'Vercel', 20_00, 'monthly', '2026-12-30', 'active', 'Hosting');


  const insExpense = db.prepare(`
    INSERT INTO expenses (team_id, user_id, amount_paise, original_amount, currency, fx_rate, category, merchant, description,
                          spent_on, status, submitted_at, decided_by, decided_at, decision_note, reimbursed_at, created_at, updated_at)
    VALUES (@team, @user, @amount, @original, @currency, @fx, @category, @merchant, @description,
            @spentOn, @status, @submittedAt, @decidedBy, @decidedAt, @note, @reimbursedAt, @createdAt, @updatedAt)
  `);
  const insEvent = db.prepare(`
    INSERT INTO expense_events (expense_id, actor_id, from_status, to_status, note, created_at) VALUES (?, ?, ?, ?, ?, ?)
  `);

  expenses.sort((a, b) => a.spentOn.localeCompare(b.spentOn));
  for (const e of expenses) {
    const createdAt = e.createdAt ?? morningAfter(e.spentOn);
    const submittedAt = e.status === 'draft' ? null : plusHours(createdAt, 1);
    const decided = ['approved', 'rejected', 'reimbursed'].includes(e.status);
    const decidedAt = decided ? plusHours(createdAt, 20) : null;
    const reimbursedAt = e.status === 'reimbursed' ? plusHours(createdAt, 44) : null;
    const approver = approverFor(e.user);
    const amount = Math.round(e.rupees * 100);

    const id = Number(
      insExpense.run({
        team: teamOf(e.user),
        user: e.user,
        amount,
        original: e.original ?? e.rupees,
        currency: e.currency ?? 'INR',
        fx: e.fx ?? 1,
        category: e.category,
        merchant: e.merchant,
        description: e.description ?? '',
        spentOn: e.spentOn,
        status: e.status,
        submittedAt,
        decidedBy: decided ? approver : null,
        decidedAt,
        note: e.note ?? null,
        reimbursedAt,
        createdAt,
        updatedAt: reimbursedAt ?? decidedAt ?? submittedAt ?? createdAt,
      }).lastInsertRowid,
    );

    insEvent.run(id, e.user, null, 'draft', null, createdAt);
    if (submittedAt) insEvent.run(id, e.user, 'draft', 'submitted', null, submittedAt);
    if (decidedAt) {
      const to = e.status === 'rejected' ? 'rejected' : 'approved';
      insEvent.run(id, approver, 'submitted', to, e.note ?? null, decidedAt);
    }
    if (reimbursedAt) {
      insEvent.run(id, approver, 'approved', 'reimbursed', null, reimbursedAt);
      ledger.push({ at: reimbursedAt, user: e.user, amount, kind: 'reimbursement', refType: 'expense', refId: id, memo: `Claim #${id}`, by: approver });
    }
  }

  // Petty cash advances, transfers and withdrawals
  ledger.push(
    { at: '2026-11-03T06:00:00.000Z', user: 3, amount: 10_000_00, kind: 'topup', memo: 'Travel advance, Mumbai trip', by: 1 },
    { at: '2026-11-18T07:30:00.000Z', user: 4, amount: 5_000_00, kind: 'topup', memo: 'Petty cash advance', by: 2 },
    { at: '2026-11-22T12:15:00.000Z', user: 3, amount: -1_200_00, kind: 'transfer_out', refType: 'user', refId: 5, memo: 'Cab share', by: 3 },
    { at: '2026-11-22T12:15:00.000Z', user: 5, amount: 1_200_00, kind: 'transfer_in', refType: 'user', refId: 3, memo: 'Cab share', by: 3 },
    { at: '2026-11-30T10:00:00.000Z', user: 3, amount: -6_000_00, kind: 'withdrawal', refType: 'bank_account', refId: 1, memo: 'To HDFC Bank ••4321', by: 3 },
    { at: '2026-12-06T09:00:00.000Z', user: 8, amount: 3_000_00, kind: 'topup', memo: 'Petty cash advance', by: 7 },
  );

  ledger.sort((a, b) => a.at.localeCompare(b.at));
  const balances = new Map<number, number>();
  const insEntry = db.prepare(`
    INSERT INTO ledger_entries (user_id, amount_paise, kind, ref_type, ref_id, memo, balance_after, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const l of ledger) {
    const next = (balances.get(l.user) ?? 0) + l.amount;
    balances.set(l.user, next);
    insEntry.run(l.user, l.amount, l.kind, l.refType ?? null, l.refId ?? null, l.memo, next, l.by, l.at);
  }
  const setBal = db.prepare('UPDATE wallets SET balance_paise = ? WHERE user_id = ?');
  for (const [user, bal] of balances) setBal.run(bal, user);

  // Bank accounts
  const insBank = db.prepare('INSERT INTO bank_accounts (user_id, holder_name, account_last4, ifsc) VALUES (?, ?, ?, ?)');
  insBank.run(3, 'Kabir Rao', '4321', 'HDFC0001234');
  insBank.run(4, 'Meera Nair', '8810', 'ICIC0000456');
  insBank.run(8, 'Vikram Joshi', '1177', 'KKBK0000678');

  // Budgets
  const insBudget = db.prepare('INSERT INTO budgets (team_id, user_id, category, amount_paise, created_by) VALUES (?, ?, ?, ?, ?)');
  const budgetId = (team: number, user: number | null, category: string, rupees: number, by: number) =>
    Number(insBudget.run(team, user, category, rupees * 100, by).lastInsertRowid);
  budgetId(1, null, 'Travel', 60_000, 1);
  const foodBudget = budgetId(1, null, 'Food', 10_000, 1);
  budgetId(1, null, 'Software', 25_000, 1);
  budgetId(1, null, 'Lodging', 30_000, 1);
  const kabirTravel = budgetId(1, 3, 'Travel', 25_000, 2);
  budgetId(2, null, 'Travel', 40_000, 6);
  budgetId(2, null, 'Lodging', 25_000, 6);

  const insAlert = db.prepare('INSERT INTO budget_alerts (budget_id, month, threshold, spent_paise, created_at) VALUES (?, ?, ?, ?, ?)');
  insAlert.run(foodBudget, '2026-12', 80, 8_500_00, '2026-12-12T09:00:00.000Z');
  insAlert.run(kabirTravel, '2026-12', 80, 21_850_00, '2026-12-05T08:00:00.000Z');

  // Recurring
  const insRec = db.prepare(`
    INSERT INTO recurring_expenses (team_id, user_id, amount, currency, category, merchant, description, start_on, next_run_on)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insRec.run(1, 3, 45, 'USD', 'Software', 'AWS', 'Staging account', '2026-10-31', '2026-12-31');
  insRec.run(1, 3, 1249, 'INR', 'Software', 'Figma', 'Personal seat', '2026-09-15', '2026-12-15');
  insRec.run(1, 2, 7500, 'INR', 'Office', 'WeWork', 'Hot desk membership', '2026-08-01', '2027-01-01');
  insRec.run(2, 8, 30, 'USD', 'Software', 'Vercel', 'Pro plan', '2026-11-30', '2026-12-30');

  // A few notifications
  const insNote = db.prepare('INSERT INTO notifications (user_id, kind, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insNote.run(2, 'expense.submitted', 'Meera Nair submitted a claim', 'Bombay Canteen · ₹1,500.00', null, '2026-12-13T05:30:00.000Z');
  insNote.run(2, 'budget.alert', 'Team Food budget at 80%', '₹8,500.00 of ₹10,000.00 spent in 2026-12', '/budgets', '2026-12-12T09:00:00.000Z');
  insNote.run(3, 'expense.approved', 'Your claim was approved', 'IndiGo · ₹18,450.00', null, '2026-12-05T01:00:00.000Z');
})();

const counts = db.prepare('SELECT (SELECT COUNT(*) FROM users) u, (SELECT COUNT(*) FROM expenses) e, (SELECT COUNT(*) FROM ledger_entries) l').get() as Record<string, number>;
console.log(`Seeded ${counts.u} users, ${counts.e} expenses, ${counts.l} ledger entries.`);
