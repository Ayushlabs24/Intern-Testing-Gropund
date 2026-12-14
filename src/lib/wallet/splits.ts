import { audit } from '../audit/log';
import { loadMember, type Member } from '../auth/session';
import { conflict, forbidden, notFound, unprocessable } from '../core/errors';
import { formatINR } from '../core/money';
import { db, nowIso } from '../db';
import { getExpense } from '../expenses/repo';
import { notify } from '../notifications/service';
import { transfer } from './service';

export interface Split {
  id: number;
  expense_id: number;
  payer_id: number;
  payer_name: string;
  user_id: number;
  user_name: string;
  share_paise: number;
  merchant: string;
  settled_at: string | null;
  created_at: string;
}

/** Divide `totalPaise` equally between `count` people. */
export function equalShares(totalPaise: number, count: number): number[] {
  if (count < 1) throw unprocessable('At least one participant is required');
  const share = Math.round(totalPaise / count);
  return Array.from({ length: count }, () => share);
}

const insertStmt = db.prepare('INSERT INTO expense_splits (expense_id, payer_id, user_id, share_paise) VALUES (?, ?, ?, ?)');
const existingStmt = db.prepare('SELECT COUNT(*) AS n FROM expense_splits WHERE expense_id = ?');

/**
 * Split one of your approved claims equally between you and `participantIds`.
 * Each participant then owes you their share.
 */
export async function createSplit(payer: Member, expenseId: number, participantIds: number[]) {
  const expense = getExpense(expenseId);
  if (!expense || expense.user_id !== payer.userId) throw notFound('Expense');
  if (expense.status !== 'approved' && expense.status !== 'reimbursed') {
    throw conflict('Only approved claims can be split');
  }
  if ((existingStmt.get(expenseId) as { n: number }).n > 0) throw conflict('This claim is already split');

  const others = [...new Set(participantIds)].filter((id) => id !== payer.userId);
  for (const id of others) {
    const m = loadMember(id);
    if (!m || m.teamId !== payer.teamId) throw notFound(`Member ${id}`);
  }

  const shares = equalShares(expense.amount_paise, others.length + 1);
  db.transaction(() => {
    others.forEach((userId, i) => insertStmt.run(expenseId, payer.userId, userId, shares[i + 1]));
  })();

  audit(payer, 'split.create', 'expense', expenseId, { participants: others, shares });
  for (const userId of others) {
    await notify(userId, 'wallet.transfer', `${payer.name} split ${expense.merchant} with you`, `Your share: ${formatINR(shares[1])}`, '/wallet');
  }
  return { expenseId, payerShare: shares[0], shares: others.map((userId, i) => ({ userId, sharePaise: shares[i + 1] })) };
}

const SORTABLE = ['created_at', 'share_paise', 'settled_at'];

/** Splits where you are the payer or the person who owes. */
export function listSplits(member: Member, sort = 'created_at desc') {
  const [column, direction = 'desc'] = sort.split(' ');
  if (!SORTABLE.includes(column)) throw unprocessable(`Cannot sort by ${column}`);
  return db
    .prepare(
      `SELECT s.*, p.name AS payer_name, u.name AS user_name, e.merchant
       FROM expense_splits s
       JOIN users p ON p.id = s.payer_id
       JOIN users u ON u.id = s.user_id
       JOIN expenses e ON e.id = s.expense_id
       WHERE s.payer_id = ? OR s.user_id = ?
       ORDER BY s.${column} ${direction}`,
    )
    .all(member.userId, member.userId) as Split[];
}

const getStmt = db.prepare(`
  SELECT s.*, p.name AS payer_name, p.email AS payer_email, u.name AS user_name, e.merchant
  FROM expense_splits s
  JOIN users p ON p.id = s.payer_id JOIN users u ON u.id = s.user_id JOIN expenses e ON e.id = s.expense_id
  WHERE s.id = ?
`);
const settleStmt = db.prepare('UPDATE expense_splits SET settled_at = ? WHERE id = ?');

/** Pay back your share: moves the money from the debtor's wallet to the payer's. */
export async function settleSplit(member: Member, splitId: number) {
  const split = getStmt.get(splitId) as (Split & { payer_email: string }) | undefined;
  if (!split) throw notFound('Split');
  if (split.settled_at) throw conflict('Already settled');

  const debtor = loadMember(split.user_id);
  if (!debtor || debtor.teamId !== member.teamId) throw forbidden();

  await transfer(debtor, split.payer_email, (split.share_paise / 100).toFixed(2), `Settle-up: ${split.merchant}`);
  settleStmt.run(nowIso(), splitId);

  audit(member, 'split.settle', 'split', splitId, { amount: split.share_paise });
  return { ok: true };
}
