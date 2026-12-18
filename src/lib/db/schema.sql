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

-- Uploaded bills/screenshots used by Smart Expense Capture.
CREATE TABLE IF NOT EXISTS expense_captures (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id          INTEGER NOT NULL REFERENCES teams(id),
  user_id          INTEGER NOT NULL REFERENCES users(id),
  kind             TEXT NOT NULL CHECK (kind IN ('bill', 'screenshot')),
  file_name        TEXT NOT NULL,
  mime             TEXT NOT NULL,
  stored_name      TEXT NOT NULL,
  ocr_text         TEXT NOT NULL DEFAULT '',
  extraction_json  TEXT NOT NULL DEFAULT '{}',
  invoice_number   TEXT,
  expense_id       INTEGER REFERENCES expenses(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_expense_captures_user ON expense_captures(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_expense_captures_invoice ON expense_captures(team_id, invoice_number);

-- Owner-facing employee profile used by Employee Financial Management.
CREATE TABLE IF NOT EXISTS employee_profiles (
  user_id            INTEGER PRIMARY KEY REFERENCES users(id),
  phone              TEXT NOT NULL DEFAULT '',
  department         TEXT NOT NULL DEFAULT '',
  title              TEXT NOT NULL DEFAULT '',
  employee_code      TEXT NOT NULL DEFAULT '',
  location           TEXT NOT NULL DEFAULT '',
  manager_name       TEXT NOT NULL DEFAULT '',
  emergency_contact  TEXT NOT NULL DEFAULT '',
  notes              TEXT NOT NULL DEFAULT '',
  updated_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id        INTEGER NOT NULL REFERENCES teams(id),
  user_id        INTEGER NOT NULL REFERENCES users(id),
  name           TEXT NOT NULL,
  vendor         TEXT NOT NULL,
  cost_paise     INTEGER NOT NULL CHECK (cost_paise > 0),
  currency       TEXT NOT NULL DEFAULT 'INR',
  billing_cycle  TEXT NOT NULL CHECK (billing_cycle IN ('monthly', 'quarterly', 'yearly')),
  renewal_on     TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'unused', 'cancelled')),
  notes          TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_subscriptions_team_user ON subscriptions(team_id, user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_renewal ON subscriptions(team_id, renewal_on);

-- Pending payment priority and employee follow-ups.
CREATE TABLE IF NOT EXISTS payment_priorities (
  expense_id       INTEGER PRIMARY KEY REFERENCES expenses(id),
  team_id          INTEGER NOT NULL REFERENCES teams(id),
  score            INTEGER NOT NULL,
  level            TEXT NOT NULL CHECK (level IN ('high', 'medium', 'low')),
  age_days         INTEGER NOT NULL,
  overdue_days     INTEGER NOT NULL,
  follow_up_count  INTEGER NOT NULL DEFAULT 0,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_priorities_team_level ON payment_priorities(team_id, level, score);

CREATE TABLE IF NOT EXISTS payment_follow_ups (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id   INTEGER NOT NULL REFERENCES expenses(id),
  team_id      INTEGER NOT NULL REFERENCES teams(id),
  user_id      INTEGER NOT NULL REFERENCES users(id),
  message      TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_follow_ups_expense ON payment_follow_ups(expense_id, created_at);

CREATE TABLE IF NOT EXISTS payment_follow_up_responses (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  follow_up_id  INTEGER NOT NULL UNIQUE REFERENCES payment_follow_ups(id),
  expense_id    INTEGER NOT NULL REFERENCES expenses(id),
  actor_id      INTEGER NOT NULL REFERENCES users(id),
  body          TEXT NOT NULL,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_history (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  expense_id   INTEGER NOT NULL REFERENCES expenses(id),
  actor_id     INTEGER REFERENCES users(id),
  kind         TEXT NOT NULL CHECK (kind IN ('followup', 'response', 'status_change', 'priority_update')),
  note         TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payment_history_expense ON payment_history(expense_id, id);
