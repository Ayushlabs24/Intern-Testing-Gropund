import { audit } from '../audit/log';
import { requirePermission, requireSameTeam } from '../auth/permissions';
import { loadMember, type Member } from '../auth/session';
import { badRequest, notFound, unprocessable } from '../core/errors';
import { formatINR } from '../core/money';
import { dayBoundsUtcIso, monthBoundsUtcIso, TEAM_TZ, todayIn } from '../core/time';
import { tx } from '../db';
import { notify } from '../notifications/service';
import { parseRupeesToPaise } from './amount';
import { getBankAccount, lookupIfsc } from './bank';
import {
  balanceBefore,
  entriesBetween,
  findUserByEmail,
  getDailyLimitPaise,
  getWallet,
  listEntries,
  MAX_DAILY_WITHDRAWAL_LIMIT_PAISE,
  setDailyLimitPaise,
  withdrawnBetween,
  writeEntry,
} from './repo';

export function getBalance(userId: number): number {
  return getWallet(userId).balance_paise;
}

export function getLedger(userId: number, cursor?: string) {
  return listEntries(userId, cursor);
}

/** Team-scoped wallet & ledger lookup for self or team admins/owners. */
export function getTeamWallet(actor: Member, targetUserId: number, cursor?: string) {
  if (targetUserId !== actor.userId) {
    requirePermission(actor, 'wallet.view_team');
    const target = loadMember(targetUserId);
    if (!target) throw notFound('Member');
    requireSameTeam(actor, target.teamId);
  }
  return { userId: targetUserId, balancePaise: getBalance(targetUserId), ledger: getLedger(targetUserId, cursor) };
}

/**
 * Credits an approved claim to the claimant's wallet.
 * Called by the expenses module inside its own transaction.
 */
export function creditReimbursement(userId: number, amountPaise: number, expenseId: number, actorId: number): void {
  const wallet = getWallet(userId);
  writeEntry({
    userId,
    amount: amountPaise,
    balanceAfter: wallet.balance_paise + amountPaise,
    kind: 'reimbursement',
    refType: 'expense',
    refId: expenseId,
    memo: `Claim #${expenseId}`,
    createdBy: actorId,
  });
}

/** Admins can advance petty cash to a teammate. */
export async function topUp(actor: Member, targetUserId: number, amountInput: unknown, memo: string) {
  requirePermission(actor, 'wallet.topup');
  const target = loadMember(targetUserId);
  if (!target) throw notFound('Member');
  requireSameTeam(actor, target.teamId);

  const amount = parseRupeesToPaise(amountInput);
  const entryId = tx(() => {
    const wallet = getWallet(targetUserId);
    return writeEntry({
      userId: targetUserId,
      amount,
      balanceAfter: wallet.balance_paise + amount,
      kind: 'topup',
      memo: memo || 'Petty cash advance',
      createdBy: actor.userId,
    });
  });

  audit(actor, 'wallet.topup', 'ledger_entry', entryId, { to: targetUserId, amount });
  await notify(targetUserId, 'wallet.topup', `${actor.name} added ${formatINR(amount)} to your wallet`, memo, '/wallet');
  return { entryId, balance: getBalance(targetUserId) };
}

/** Moves money from the signed-in member's wallet to a teammate's. */
export async function transfer(sender: Member, toEmail: string, amountInput: unknown, memo: string) {
  const amount = parseRupeesToPaise(amountInput);
  const email = toEmail.trim();
  if (email.toLowerCase() === sender.email.toLowerCase()) throw badRequest('You cannot transfer money to yourself');

  const recipient = findUserByEmail(email);
  if (!recipient) throw notFound('No teammate with that email');
  if (recipient.id === sender.userId) throw badRequest('You cannot transfer money to yourself');
  const recipientMember = loadMember(recipient.id);
  if (!recipientMember) throw notFound('No teammate with that email');
  requireSameTeam(sender, recipientMember.teamId);

  const transferId = tx(() => {
    const from = getWallet(sender.userId);
    const to = getWallet(recipient.id);
    if (from.balance_paise < amount) throw unprocessable('Insufficient wallet balance');

    const outId = writeEntry({
      userId: sender.userId,
      amount: -amount,
      balanceAfter: from.balance_paise - amount,
      kind: 'transfer_out',
      refType: 'user',
      refId: recipient.id,
      memo: memo || `To ${recipient.name}`,
      createdBy: sender.userId,
    });
    writeEntry({
      userId: recipient.id,
      amount,
      balanceAfter: to.balance_paise + amount,
      kind: 'transfer_in',
      refType: 'user',
      refId: sender.userId,
      memo: memo || `From ${sender.name}`,
      createdBy: sender.userId,
    });
    return outId;
  });

  audit(sender, 'wallet.transfer', 'ledger_entry', transferId, { to: recipient.id, amount });
  await notify(recipient.id, 'wallet.transfer', `${sender.name} sent you ${formatINR(amount)}`, memo, '/wallet');
  return { transferId, balance: getBalance(sender.userId) };
}

export function getWithdrawalLimitStatus(userId: number) {
  const { fromIso, toIso } = dayBoundsUtcIso(todayIn(TEAM_TZ), TEAM_TZ);
  const withdrawnTodayPaise = withdrawnBetween(userId, fromIso, toIso);
  const dailyLimitPaise = getDailyLimitPaise(userId);
  return {
    withdrawnTodayPaise,
    dailyLimitPaise,
    remainingTodayPaise: Math.max(0, dailyLimitPaise - withdrawnTodayPaise),
  };
}

/** Owners can customize a teammate's daily withdrawal limit between ₹0 and ₹5,00,000. */
export function setMemberWithdrawalLimit(actor: Member, targetUserId: number, limitInput: unknown) {
  requirePermission(actor, 'wallet.limit_set');
  const target = loadMember(targetUserId);
  if (!target) throw notFound('Member');
  requireSameTeam(actor, target.teamId);

  const raw = typeof limitInput === 'string' ? Number(limitInput.replace(/[,\s₹]/g, '')) : limitInput;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || Math.round(raw * 100) / 100 !== raw) {
    throw badRequest('Enter a valid non-negative amount with at most two decimal places');
  }
  const limitPaise = Math.round(raw * 100);
  if (limitPaise > MAX_DAILY_WITHDRAWAL_LIMIT_PAISE) {
    throw badRequest('Daily withdrawal limit cannot exceed ₹5,00,000');
  }

  setDailyLimitPaise(targetUserId, limitPaise, actor.userId);
  audit(actor, 'wallet.limit_set', 'wallet', targetUserId, { limitPaise });
  return { userId: targetUserId, dailyLimitPaise: limitPaise };
}

/** Pays out wallet money to one of the member's verified bank accounts. */
export async function withdraw(member: Member, amountInput: unknown, bankAccountId: number) {
  const amount = parseRupeesToPaise(amountInput);
  const account = getBankAccount(bankAccountId, member.userId);
  const branch = await lookupIfsc(account.ifsc);

  const entryId = tx(() => {
    const { fromIso, toIso } = dayBoundsUtcIso(todayIn(TEAM_TZ), TEAM_TZ);
    const withdrawnToday = withdrawnBetween(member.userId, fromIso, toIso);
    const dailyLimit = getDailyLimitPaise(member.userId);
    const remaining = Math.max(0, dailyLimit - withdrawnToday);
    if (withdrawnToday + amount > dailyLimit) {
      throw unprocessable(`Daily withdrawal limit exceeded. You can still withdraw ${formatINR(remaining)} today`);
    }

    const wallet = getWallet(member.userId);
    if (wallet.balance_paise < amount) throw unprocessable('Insufficient wallet balance');
    return writeEntry({
      userId: member.userId,
      amount: -amount,
      balanceAfter: wallet.balance_paise - amount,
      kind: 'withdrawal',
      refType: 'bank_account',
      refId: account.id,
      memo: `To ${branch.bank} ••${account.account_last4}`,
      createdBy: member.userId,
    });
  });

  audit(member, 'wallet.withdraw', 'ledger_entry', entryId, { amount, bankAccountId });
  return { entryId, balance: getBalance(member.userId) };
}

/** Month statement: opening balance, every entry, closing balance. */
export function statement(userId: number, month: string) {
  const { fromIso, toIso } = monthBoundsUtcIso(month);

  const opening = balanceBefore(userId, fromIso);
  const entries = entriesBetween(userId, fromIso, toIso);
  const credits = entries.filter((e) => e.amount_paise > 0).reduce((s, e) => s + e.amount_paise, 0);
  const debits = entries.filter((e) => e.amount_paise < 0).reduce((s, e) => s - e.amount_paise, 0);
  const closing = entries.length ? entries[entries.length - 1].balance_after : opening;

  return { month, opening, credits, debits, closing, entries };
}

/** Team-scoped statement lookup for self or team admins/owners. */
export function statementForActor(actor: Member, targetUserId: number, month: string) {
  if (targetUserId !== actor.userId) {
    requirePermission(actor, 'wallet.view_team');
    const target = loadMember(targetUserId);
    if (!target) throw notFound('Member');
    requireSameTeam(actor, target.teamId);
  }
  return statement(targetUserId, month);
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function formatIstTimestamp(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const h = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')} ${h}:${get('minute')}:${get('second')} IST`;
}

/** Renders an Excel-safe UTF-8 CSV monthly statement in IST. */
export function statementCsv(actor: Member, targetUserId: number, month: string): string {
  const s = statementForActor(actor, targetUserId, month);
  const rows: string[][] = [
    ['Date (IST)', 'Type', 'Memo', 'Amount (INR)', 'Running Balance (INR)'],
    [`${month}-01 00:00:00 IST`, 'opening_balance', 'Opening balance', '', (s.opening / 100).toFixed(2)],
    ...s.entries.map((e) => [
      formatIstTimestamp(e.created_at),
      e.kind,
      e.memo,
      (e.amount_paise / 100).toFixed(2),
      (e.balance_after / 100).toFixed(2),
    ]),
    [`${month} end`, 'closing_balance', 'Closing balance', '', (s.closing / 100).toFixed(2)],
  ];
  return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
}
