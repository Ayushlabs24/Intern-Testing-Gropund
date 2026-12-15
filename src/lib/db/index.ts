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

  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  applySchema(db);
  return db;
}

export function applySchema(db: Database.Database): void {
  db.exec(fs.readFileSync(SCHEMA_PATH, 'utf8'));
}

export const db: Database.Database = globalThis.__db ?? (globalThis.__db = open());

export const nowIso = () => new Date().toISOString();

/** Run fn inside an IMMEDIATE transaction (serializes writers across processes) and return its result. */
export function tx<T>(fn: () => T): T {
  return db.transaction(fn).immediate();
}
