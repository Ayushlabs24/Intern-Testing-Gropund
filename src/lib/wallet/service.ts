import { audit } from '../audit/log';
import { requirePermission, requireSameTeam } from '../auth/permissions';
import { loadMember, type Member } from '../auth/session';
import { badRequest, notFound, unprocessable } from '../core/errors';
import { formatINR } from '../core/money';
import { monthBoundsUtcIso } from '../core/time';
import { tx } from '../db';
import { notify } from '../notifications/service';
import { parseRupeesToPaise } from './amount';
import { getBankAccount, lookupIfsc } from './bank';
import { balanceBefore, entriesBetween, findUserByEmail, getWallet, listEntries, writeEntry } from './repo';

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

/** Pays out wallet money to one of the member's verified bank accounts. */
export async function withdraw(member: Member, amountInput: unknown, bankAccountId: number) {
  const amount = parseRupeesToPaise(amountInput);
  const account = getBankAccount(bankAccountId, member.userId);
  const branch = await lookupIfsc(account.ifsc);

  const entryId = tx(() => {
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
