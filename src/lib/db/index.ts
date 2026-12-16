import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const DB_PATH = process.env.DATABASE_PATH ?? path.join(process.cwd(), 'data', 'app.db');
const SCHEMA_PATH = path.join(process.cwd(), 'src', 'lib', 'db', 'schema.sql');

declare global {
  // Reuse one connection across hot reloads in development.
  // eslint-disable-next-line no-var
  var __db: Database.Database | undefined;
}

function open(): Database.Database {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

  const db = new Database(DB_PATH, {
    timeout: Number(process.env.DB_BUSY_TIMEOUT ?? 5000),
  });

  db.pragma('foreign_keys = ON');
  applySchema(db);
  return db;
}

export function applySchema(db: Database.Database): void {
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));

  // CREATE TABLE IF NOT EXISTS does not add columns to an existing database.
  // Keep these additions nullable/defaulted so old records remain valid.
  const ensureColumn = (table: string, column: string, definition: string) => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((item) => item.name === column)) {
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
      } catch (error) {
        // Separate app workers can inspect the old schema at the same time.
        // If another worker added this column first, treat that as success.
        const refreshed = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
        if (!refreshed.some((item) => item.name === column)) throw error;
      }
    }
  };

  ensureColumn('expenses', 'recurring_occurrence_key', 'recurring_occurrence_key TEXT');
  ensureColumn('recurring_expenses', 'end_on', 'end_on TEXT');
  ensureColumn('recurring_expenses', 'pause_until', 'pause_until TEXT');
  ensureColumn('recurring_expenses', 'skip_next_run', 'skip_next_run INTEGER NOT NULL DEFAULT 0 CHECK (skip_next_run IN (0, 1))');

  // Historical recurring claims keep a NULL key. New scheduler-created claims
  // receive a stable key, so this protects retries without deleting old rows.
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_expenses_recurring_occurrence
      ON expenses(recurring_occurrence_key)
      WHERE recurring_occurrence_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_recurring_active_next_run
      ON recurring_expenses(active, next_run_on);
  `);
}

export const db: Database.Database = globalThis.__db ?? (globalThis.__db = open());

export const nowIso = () => new Date().toISOString();

/** Run fn inside a transaction and return its result. */
export function tx<T>(fn: () => T): T {
  return db.transaction(fn)();
}
