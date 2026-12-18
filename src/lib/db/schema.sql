-- Ledgerly schema. Applied on every start; every statement must be idempotent.

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  email       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS teams (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- A user belongs to exactly one team.
CREATE TABLE IF NOT EXISTS team_members (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id),
  team_id     INTEGER NOT NULL REFERENCES teams(id),
  role        TEXT NOT NULL CHECK (role IN ('member', 'admin', 'owner')),
  joined_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_team_members_team ON team_members(team_id);

CREATE TABLE IF NOT EXISTS invites (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id      INTEGER NOT NULL REFERENCES teams(id),
  email        TEXT NOT NULL COLLATE NOCASE,
  role         TEXT NOT NULL CHECK (role IN ('member', 'admin')),
  token        TEXT NOT NULL UNIQUE,
  invited_by   INTEGER NOT NULL REFERENCES users(id),
  expires_at   TEXT NOT NULL,
  accepted_at  TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Reimbursement wallet: money the company owes (or has advanced to) a member.
CREATE TABLE IF NOT EXISTS wallets (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id),
  balance_paise  INTEGER NOT NULL DEFAULT 0 CHECK (balance_paise >= 0),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS bank_accounts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  holder_name   TEXT NOT NULL,
  account_last4 TEXT NOT NULL,
  ifsc          TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Append-only. balance_after is the wallet balance right after this entry.
CREATE TABLE IF NOT EXISTS ledger_entries (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id),
  amount_paise   INTEGER NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('topup', 'reimbursement', 'transfer_in', 'transfer_out', 'withdrawal', 'adjustment')),
  ref_type       TEXT,
  ref_id         INTEGER,
  memo           TEXT NOT NULL DEFAULT '',
  balance_after  INTEGER NOT NULL,
  created_by     INTEGER REFERENCES users(id),
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger_entries(user_id, created_at);

CREATE TABLE IF NOT EXISTS expenses (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id          INTEGER NOT NULL REFERENCES teams(id),
  user_id          INTEGER NOT NULL REFERENCES users(id),
  amount_paise     INTEGER NOT NULL CHECK (amount_paise > 0),
  original_amount  REAL NOT NULL,
  currency         TEXT NOT NULL DEFAULT 'INR',
  fx_rate          REAL NOT NULL DEFAULT 1,
  category         TEXT NOT NULL,
  merchant         TEXT NOT NULL DEFAULT '',
  description      TEXT NOT NULL DEFAULT '',
  spent_on         TEXT NOT NULL,
  receipt_url      TEXT,
  status           TEXT NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'reimbursed')),
  source           TEXT NOT NULL DEFAULT 'app',
  recurring_id     INTEGER,
  submitted_at     TEXT,
  decided_by       INTEGER REFERENCES users(id),
  decided_at       TEXT,
  decision_note    TEXT,
  reimbursed_at    TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expenses_created_at ON expenses(created_at);
CREATE INDEX IF NOT EXISTS idx_expenses_team_status ON expenses(team_id, status);

CREATE TABLE IF NOT EXISTS expense_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id   INTEGER NOT NULL REFERENCES expenses(id),
  actor_id     INTEGER NOT NULL REFERENCES users(id),
  from_status  TEXT,
  to_status    TEXT NOT NULL,
  note         TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expense_events_expense ON expense_events(expense_id);

-- user_id NULL means a team-wide budget.
CREATE TABLE IF NOT EXISTS budgets (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id       INTEGER NOT NULL REFERENCES teams(id),
  user_id       INTEGER REFERENCES users(id),
  category      TEXT NOT NULL,
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  created_by    INTEGER NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (team_id, user_id, category)
);

CREATE TABLE IF NOT EXISTS budget_alerts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  budget_id    INTEGER NOT NULL REFERENCES budgets(id),
  month        TEXT NOT NULL,
  threshold    INTEGER NOT NULL,
  spent_paise  INTEGER NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS recurring_expenses (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id         INTEGER NOT NULL REFERENCES teams(id),
  user_id         INTEGER NOT NULL REFERENCES users(id),
  amount          REAL NOT NULL CHECK (amount > 0),
  currency        TEXT NOT NULL DEFAULT 'INR',
  category        TEXT NOT NULL,
  merchant        TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  start_on        TEXT NOT NULL,
  next_run_on     TEXT NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  link        TEXT,
  read_at     TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id     INTEGER NOT NULL,
  actor_id    INTEGER NOT NULL,
  action      TEXT NOT NULL,
  entity      TEXT NOT NULL,
  entity_id   INTEGER,
  details     TEXT NOT NULL DEFAULT '{}',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_team ON audit_log(team_id, created_at);

CREATE TABLE IF NOT EXISTS daily_reports (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  report_date  TEXT NOT NULL,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  mtd_count    INTEGER NOT NULL,
  mtd_total    INTEGER NOT NULL,
  generated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_limits (
  user_id            INTEGER PRIMARY KEY REFERENCES users(id),
  daily_limit_paise  INTEGER NOT NULL CHECK (daily_limit_paise >= 0 AND daily_limit_paise <= 50000000),
  updated_by         INTEGER REFERENCES users(id),
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS money_requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id       INTEGER NOT NULL REFERENCES teams(id),
  requester_id  INTEGER NOT NULL REFERENCES users(id),
  payer_id      INTEGER NOT NULL REFERENCES users(id),
  amount_paise  INTEGER NOT NULL CHECK (amount_paise > 0),
  memo          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'declined', 'cancelled', 'expired')),
  expires_at    TEXT NOT NULL,
  responded_at  TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_money_requests_payer ON money_requests(payer_id, status);
CREATE INDEX IF NOT EXISTS idx_money_requests_requester ON money_requests(requester_id, status);

CREATE TABLE IF NOT EXISTS scheduled_transfers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id        INTEGER NOT NULL REFERENCES teams(id),
  sender_id      INTEGER NOT NULL REFERENCES users(id),
  recipient_id   INTEGER NOT NULL REFERENCES users(id),
  amount_paise   INTEGER NOT NULL CHECK (amount_paise > 0),
  memo           TEXT NOT NULL DEFAULT '',
  scheduled_for  TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'executed', 'cancelled', 'failed')),
  failure_reason TEXT,
  executed_at    TEXT,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_sched_transfers_due ON scheduled_transfers(status, scheduled_for);
