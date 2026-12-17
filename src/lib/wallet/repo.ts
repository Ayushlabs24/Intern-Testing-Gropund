import { db, nowIso } from '../db';
import { decodeCursor, encodeCursor } from '../core/cursor';
import { badRequest } from '../core/errors';

export type LedgerKind = 'topup' | 'reimbursement' | 'transfer_in' | 'transfer_out' | 'withdrawal' | 'adjustment';

export interface Wallet {
  user_id: number;
  balance_paise: number;
  updated_at: string;
}

export interface LedgerEntry {
  id: number;
  user_id: number;
  amount_paise: number;
  kind: LedgerKind;
  ref_type: string | null;
  ref_id: number | null;
  memo: string;
  balance_after: number;
  created_by: number | null;
  created_by_name: string | null;
  created_at: string;
}

const getWalletStmt = db.prepare('SELECT * FROM wallets WHERE user_id = ?');
const createWalletStmt = db.prepare('INSERT OR IGNORE INTO wallets (user_id, balance_paise) VALUES (?, 0)');

export function getWallet(userId: number): Wallet {
  createWalletStmt.run(userId);
  return getWalletStmt.get(userId) as Wallet;
}

const setBalanceStmt = db.prepare('UPDATE wallets SET balance_paise = ?, updated_at = ? WHERE user_id = ?');
const insertEntryStmt = db.prepare(`
  INSERT INTO ledger_entries (user_id, amount_paise, kind, ref_type, ref_id, memo, balance_after, created_by, created_at)
  VALUES (@userId, @amount, @kind, @refType, @refId, @memo, @balanceAfter, @createdBy, @now)
`);

/**
 * Writes one ledger entry and sets the wallet to `balanceAfter`.
 * Always call inside a transaction alongside any related writes.
 */
export function writeEntry(entry: {
  userId: number;
  amount: number;
  balanceAfter: number;
  kind: LedgerKind;
  refType?: string | null;
  refId?: number | null;
  memo?: string;
  createdBy?: number | null;
}): number {
  const now = nowIso();
  setBalanceStmt.run(entry.balanceAfter, now, entry.userId);
  const info = insertEntryStmt.run({
    refType: null,
    refId: null,
    memo: '',
    createdBy: null,
    ...entry,
    now,
  });
  return Number(info.lastInsertRowid);
}

const LEDGER_PAGE = 25;
const SELECT_ENTRY = `
  SELECT l.*, u.name AS created_by_name FROM ledger_entries l
  LEFT JOIN users u ON u.id = l.created_by
`;
const firstPageStmt = db.prepare(`${SELECT_ENTRY} WHERE l.user_id = ? ORDER BY l.id DESC LIMIT ?`);
const nextPageStmt = db.prepare(`${SELECT_ENTRY} WHERE l.user_id = ? AND l.id < ? ORDER BY l.id DESC LIMIT ?`);

export function listEntries(userId: number, cursor?: string) {
  let cursorId: number | undefined;
  if (cursor) {
    const [id] = decodeCursor<[number]>(cursor, 1);
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) throw badRequest('Invalid cursor');
    cursorId = id;
  }
  const rows = (cursorId !== undefined ? nextPageStmt.all(userId, cursorId, LEDGER_PAGE) : firstPageStmt.all(userId, LEDGER_PAGE)) as LedgerEntry[];
  const last = rows[rows.length - 1];
  return { items: rows, nextCursor: rows.length === LEDGER_PAGE && last ? encodeCursor([last.id]) : null };
}

const entriesBetweenStmt = db.prepare(`
  ${SELECT_ENTRY} WHERE l.user_id = ? AND l.created_at >= ? AND l.created_at < ? ORDER BY l.id
`);
const lastBeforeStmt = db.prepare(`
  SELECT balance_after FROM ledger_entries WHERE user_id = ? AND created_at < ? ORDER BY id DESC LIMIT 1
`);

export function entriesBetween(userId: number, fromIso: string, toIso: string): LedgerEntry[] {
  return entriesBetweenStmt.all(userId, fromIso, toIso) as LedgerEntry[];
}

export function balanceBefore(userId: number, iso: string): number {
  return (lastBeforeStmt.get(userId, iso) as { balance_after: number } | undefined)?.balance_after ?? 0;
}

const withdrawnBetweenStmt = db.prepare(`
  SELECT COALESCE(SUM(-amount_paise), 0) AS total
  FROM ledger_entries
  WHERE user_id = ? AND kind = 'withdrawal' AND created_at >= ? AND created_at < ?
`);

export function withdrawnBetween(userId: number, fromIso: string, toIso: string): number {
  return (withdrawnBetweenStmt.get(userId, fromIso, toIso) as { total: number }).total;
}

export const DEFAULT_DAILY_WITHDRAWAL_LIMIT_PAISE = 5_000_000; // ₹50,000
export const MAX_DAILY_WITHDRAWAL_LIMIT_PAISE = 50_000_000; // ₹5,00,000

const getLimitStmt = db.prepare('SELECT daily_limit_paise FROM wallet_limits WHERE user_id = ?');
const upsertLimitStmt = db.prepare(`
  INSERT INTO wallet_limits (user_id, daily_limit_paise, updated_by, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(user_id) DO UPDATE SET
    daily_limit_paise = excluded.daily_limit_paise,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at
`);

export function getDailyLimitPaise(userId: number): number {
  const row = getLimitStmt.get(userId) as { daily_limit_paise: number } | undefined;
  return row ? row.daily_limit_paise : DEFAULT_DAILY_WITHDRAWAL_LIMIT_PAISE;
}

export function setDailyLimitPaise(userId: number, limitPaise: number, updatedBy: number): void {
  upsertLimitStmt.run(userId, limitPaise, updatedBy, nowIso());
}

const findUserByEmailStmt = db.prepare('SELECT id, name, email FROM users WHERE email = ?');
export function findUserByEmail(email: string) {
  return findUserByEmailStmt.get(email) as { id: number; name: string; email: string } | undefined;
}
