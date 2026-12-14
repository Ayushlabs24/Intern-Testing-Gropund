import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { db } from '../db';
import { notFound, unprocessable } from '../core/errors';

const IFSC_FILE = path.join(process.cwd(), 'data', 'ifsc-directory.json');

export interface BankAccount {
  id: number;
  user_id: number;
  holder_name: string;
  account_last4: string;
  ifsc: string;
  created_at: string;
}

const getStmt = db.prepare('SELECT * FROM bank_accounts WHERE id = ? AND user_id = ?');
const listStmt = db.prepare('SELECT * FROM bank_accounts WHERE user_id = ? ORDER BY id');
const insertStmt = db.prepare(
  'INSERT INTO bank_accounts (user_id, holder_name, account_last4, ifsc) VALUES (?, ?, ?, ?)',
);

export function getBankAccount(id: number, userId: number): BankAccount {
  const account = getStmt.get(id, userId) as BankAccount | undefined;
  if (!account) throw notFound('Bank account');
  return account;
}

export function listBankAccounts(userId: number): BankAccount[] {
  return listStmt.all(userId) as BankAccount[];
}

export async function addBankAccount(userId: number, holderName: string, accountNumber: string, ifsc: string) {
  const digits = accountNumber.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 18) throw unprocessable('Account number must have 9 to 18 digits');
  const branch = await lookupIfsc(ifsc);
  const info = insertStmt.run(userId, holderName, digits.slice(-4), ifsc.toUpperCase());
  return { id: Number(info.lastInsertRowid), bank: branch.bank };
}

/**
 * Looks up an IFSC code. Backed by a local snapshot of the RBI directory
 * (refreshed weekly by ops) so we don't depend on a third-party API.
 */
export async function lookupIfsc(ifsc: string): Promise<{ bank: string; branch: string }> {
  const directory: Record<string, { bank: string; branch: string }> = JSON.parse(await readFile(IFSC_FILE, 'utf8'));
  const entry = directory[ifsc.toUpperCase()];
  if (!entry) throw unprocessable(`Unknown IFSC code ${ifsc}`);
  return entry;
}
