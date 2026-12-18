import { audit } from '../audit/log';
import { requireSameTeam } from '../auth/permissions';
import { loadMember, type Member } from '../auth/session';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../core/errors';
import { formatINR } from '../core/money';
import { addDays, TEAM_TZ, todayIn } from '../core/time';
import { db, nowIso, tx } from '../db';
import { notify } from '../notifications/service';
import { parseRupeesToPaise } from './amount';
import { findUserByEmail, getWallet, writeEntry } from './repo';

export type ScheduledTransferStatus = 'scheduled' | 'executed' | 'cancelled' | 'failed';

export interface ScheduledTransfer {
  id: number;
  team_id: number;
  sender_id: number;
  sender_name: string;
  recipient_id: number;
  recipient_name: string;
  amount_paise: number;
  memo: string;
  scheduled_for: string;
  status: ScheduledTransferStatus;
  failure_reason: string | null;
  executed_at: string | null;
  created_at: string;
}

const MAX_SCHEDULE_AHEAD_DAYS = 90;

const insertStmt = db.prepare(`
  INSERT INTO scheduled_transfers (team_id, sender_id, recipient_id, amount_paise, memo, scheduled_for)
  VALUES (?, ?, ?, ?, ?, ?)
`);
const getByIdStmt = db.prepare(`
  SELECT s.*, snd.name AS sender_name, rec.name AS recipient_name
  FROM scheduled_transfers s
  JOIN users snd ON snd.id = s.sender_id
  JOIN users rec ON rec.id = s.recipient_id
  WHERE s.id = ?
`);
const listForUserStmt = db.prepare(`
  SELECT s.*, snd.name AS sender_name, rec.name AS recipient_name
  FROM scheduled_transfers s
  JOIN users snd ON snd.id = s.sender_id
  JOIN users rec ON rec.id = s.recipient_id
  WHERE s.sender_id = ? OR s.recipient_id = ?
  ORDER BY s.scheduled_for ASC, s.id DESC
  LIMIT 50
`);
const dueStmt = db.prepare(`
  SELECT s.*, snd.name AS sender_name, rec.name AS recipient_name
  FROM scheduled_transfers s
  JOIN users snd ON snd.id = s.sender_id
  JOIN users rec ON rec.id = s.recipient_id
  WHERE s.status = 'scheduled' AND s.scheduled_for <= ?
  ORDER BY s.scheduled_for ASC, s.id ASC
`);
const markExecutedStmt = db.prepare(`
  UPDATE scheduled_transfers SET status = 'executed', executed_at = ?
  WHERE id = ? AND status = 'scheduled'
`);
const markFailedStmt = db.prepare(`
  UPDATE scheduled_transfers SET status = 'failed', failure_reason = ?, executed_at = ?
  WHERE id = ? AND status = 'scheduled'
`);
const markCancelledStmt = db.prepare(`
  UPDATE scheduled_transfers SET status = 'cancelled'
  WHERE id = ? AND status = 'scheduled'
`);

export function scheduleTransfer(
  sender: Member,
  toEmail: string,
  amountInput: unknown,
  scheduledFor: string,
  memo = '',
): ScheduledTransfer {
  const amount = parseRupeesToPaise(amountInput);
  const email = toEmail.trim();
  if (email.toLowerCase() === sender.email.toLowerCase()) {
    throw badRequest('You cannot transfer money to yourself');
  }

  const today = todayIn(TEAM_TZ);
  const maxDate = addDays(today, MAX_SCHEDULE_AHEAD_DAYS);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledFor) || scheduledFor <= today || scheduledFor > maxDate) {
    throw unprocessable(`Scheduled date must be between ${addDays(today, 1)} and ${maxDate}`);
  }

  const recipient = findUserByEmail(email);
  if (!recipient) throw notFound('No teammate with that email');
  if (recipient.id === sender.userId) {
    throw badRequest('You cannot transfer money to yourself');
  }
  const recipientMember = loadMember(recipient.id);
  if (!recipientMember) throw notFound('No teammate with that email');
  requireSameTeam(sender, recipientMember.teamId);

  const info = insertStmt.run(sender.teamId, sender.userId, recipient.id, amount, memo.trim(), scheduledFor);
  const id = Number(info.lastInsertRowid);
  audit(sender, 'wallet.schedule_create', 'scheduled_transfer', id, { to: recipient.id, amount, scheduledFor });
  return getByIdStmt.get(id) as ScheduledTransfer;
}

export function listScheduledTransfers(member: Member): ScheduledTransfer[] {
  return listForUserStmt.all(member.userId, member.userId) as ScheduledTransfer[];
}

export function cancelScheduledTransfer(member: Member, id: number): ScheduledTransfer {
  tx(() => {
    const row = getByIdStmt.get(id) as ScheduledTransfer | undefined;
    if (!row) throw notFound('Scheduled transfer');
    if (row.sender_id !== member.userId) throw forbidden();
    if (row.status !== 'scheduled') throw conflict(`Scheduled transfer is already ${row.status}`);
    const res = markCancelledStmt.run(id);
    if (res.changes !== 1) throw conflict('Scheduled transfer is already processed');
  });

  audit(member, 'wallet.schedule_cancel', 'scheduled_transfer', id, {});
  return getByIdStmt.get(id) as ScheduledTransfer;
}

export async function runDueScheduledTransfers(todayArg?: string) {
  const today = todayArg ?? todayIn(TEAM_TZ);
  const due = dueStmt.all(today) as ScheduledTransfer[];
  const executed: { id: number; amountPaise: number }[] = [];
  const failed: { id: number; reason: string }[] = [];

  for (const item of due) {
    const now = nowIso();
    const outcome = tx((): { status: 'executed' | 'failed' | 'skipped'; reason?: string } => {
      const row = getByIdStmt.get(item.id) as ScheduledTransfer | undefined;
      if (!row || row.status !== 'scheduled') return { status: 'skipped' };

      const sender = loadMember(row.sender_id);
      const recipient = loadMember(row.recipient_id);
      if (!sender || !recipient || sender.teamId !== row.team_id || recipient.teamId !== row.team_id) {
        const reason = 'Recipient is no longer in the team';
        markFailedStmt.run(reason, now, row.id);
        return { status: 'failed', reason };
      }

      const from = getWallet(row.sender_id);
      if (from.balance_paise < row.amount_paise) {
        const reason = 'Insufficient wallet balance';
        markFailedStmt.run(reason, now, row.id);
        return { status: 'failed', reason };
      }

      const claimed = markExecutedStmt.run(now, row.id);
      if (claimed.changes !== 1) return { status: 'skipped' };

      const to = getWallet(row.recipient_id);
      const memo = row.memo || `Scheduled transfer #${row.id}`;
      writeEntry({
        userId: row.sender_id,
        amount: -row.amount_paise,
        balanceAfter: from.balance_paise - row.amount_paise,
        kind: 'transfer_out',
        refType: 'scheduled_transfer',
        refId: row.id,
        memo: `To ${row.recipient_name}: ${memo}`,
        createdBy: row.sender_id,
      });
      writeEntry({
        userId: row.recipient_id,
        amount: row.amount_paise,
        balanceAfter: to.balance_paise + row.amount_paise,
        kind: 'transfer_in',
        refType: 'scheduled_transfer',
        refId: row.id,
        memo: `From ${row.sender_name}: ${memo}`,
        createdBy: row.sender_id,
      });

      return { status: 'executed' };
    });

    if (outcome.status === 'executed') {
      executed.push({ id: item.id, amountPaise: item.amount_paise });
      await notify(
        item.sender_id,
        'wallet.transfer',
        `Scheduled transfer of ${formatINR(item.amount_paise)} to ${item.recipient_name} succeeded`,
        item.memo,
        '/wallet',
      );
      await notify(
        item.recipient_id,
        'wallet.transfer',
        `${item.sender_name} sent you ${formatINR(item.amount_paise)} (scheduled)`,
        item.memo,
        '/wallet',
      );
    } else if (outcome.status === 'failed') {
      const reason = outcome.reason ?? 'Transfer failed';
      failed.push({ id: item.id, reason });
      await notify(
        item.sender_id,
        'wallet.transfer',
        `Scheduled transfer of ${formatINR(item.amount_paise)} to ${item.recipient_name} failed: ${reason}`,
        item.memo,
        '/wallet',
      );
      if (reason === 'Insufficient wallet balance') {
        await notify(
          item.recipient_id,
          'wallet.transfer',
          `Scheduled transfer of ${formatINR(item.amount_paise)} from ${item.sender_name} failed: ${reason}`,
          item.memo,
          '/wallet',
        );
      }
    }
  }

  return { today, executed, failed };
}
