import { audit } from '../audit/log';
import { requireSameTeam } from '../auth/permissions';
import { loadMember, type Member } from '../auth/session';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../core/errors';
import { formatINR } from '../core/money';
import { db, nowIso, tx } from '../db';
import { notify } from '../notifications/service';
import { parseRupeesToPaise } from './amount';
import { findUserByEmail, getWallet, writeEntry } from './repo';

export type RequestStatus = 'pending' | 'paid' | 'declined' | 'cancelled' | 'expired';

export interface MoneyRequest {
  id: number;
  team_id: number;
  requester_id: number;
  requester_name: string;
  payer_id: number;
  payer_name: string;
  amount_paise: number;
  memo: string;
  status: RequestStatus;
  expires_at: string;
  responded_at: string | null;
  created_at: string;
}

const REQUEST_TTL_MS = 7 * 86_400_000;

const insertStmt = db.prepare(`
  INSERT INTO money_requests (team_id, requester_id, payer_id, amount_paise, memo, expires_at)
  VALUES (?, ?, ?, ?, ?, ?)
`);
const getByIdStmt = db.prepare(`
  SELECT r.*, req.name AS requester_name, pay.name AS payer_name
  FROM money_requests r
  JOIN users req ON req.id = r.requester_id
  JOIN users pay ON pay.id = r.payer_id
  WHERE r.id = ?
`);
const listIncomingStmt = db.prepare(`
  SELECT r.*, req.name AS requester_name, pay.name AS payer_name
  FROM money_requests r
  JOIN users req ON req.id = r.requester_id
  JOIN users pay ON pay.id = r.payer_id
  WHERE r.payer_id = ?
  ORDER BY r.id DESC
  LIMIT 50
`);
const listOutgoingStmt = db.prepare(`
  SELECT r.*, req.name AS requester_name, pay.name AS payer_name
  FROM money_requests r
  JOIN users req ON req.id = r.requester_id
  JOIN users pay ON pay.id = r.payer_id
  WHERE r.requester_id = ?
  ORDER BY r.id DESC
  LIMIT 50
`);
const expireOverdueStmt = db.prepare(`
  UPDATE money_requests SET status = 'expired'
  WHERE status = 'pending' AND expires_at <= ?
`);
const updateStatusIfPendingStmt = db.prepare(`
  UPDATE money_requests SET status = ?, responded_at = ?
  WHERE id = ? AND status = 'pending'
`);

export async function createMoneyRequest(requester: Member, toEmail: string, amountInput: unknown, memo = '') {
  const amount = parseRupeesToPaise(amountInput);
  const email = toEmail.trim();
  if (email.toLowerCase() === requester.email.toLowerCase()) {
    throw badRequest('You cannot request money from yourself');
  }

  const payerUser = findUserByEmail(email);
  if (!payerUser) throw notFound('No teammate with that email');
  if (payerUser.id === requester.userId) {
    throw badRequest('You cannot request money from yourself');
  }
  const payerMember = loadMember(payerUser.id);
  if (!payerMember) throw notFound('No teammate with that email');
  requireSameTeam(requester, payerMember.teamId);

  const expiresAt = new Date(Date.now() + REQUEST_TTL_MS).toISOString();
  const info = insertStmt.run(requester.teamId, requester.userId, payerUser.id, amount, memo.trim(), expiresAt);
  const requestId = Number(info.lastInsertRowid);

  audit(requester, 'wallet.request_create', 'money_request', requestId, { to: payerUser.id, amount });
  await notify(
    payerUser.id,
    'wallet.transfer',
    `${requester.name} requested ${formatINR(amount)} from you`,
    memo,
    '/wallet',
  );
  await notify(
    requester.userId,
    'wallet.transfer',
    `You requested ${formatINR(amount)} from ${payerUser.name}`,
    memo,
    '/wallet',
  );

  return getByIdStmt.get(requestId) as MoneyRequest;
}

export function listMoneyRequests(member: Member) {
  expireOverdueStmt.run(nowIso());
  return {
    incoming: listIncomingStmt.all(member.userId) as MoneyRequest[],
    outgoing: listOutgoingStmt.all(member.userId) as MoneyRequest[],
  };
}

export async function payMoneyRequest(payer: Member, requestId: number) {
  const now = nowIso();
  const { req, outId } = tx(() => {
    const row = getByIdStmt.get(requestId) as MoneyRequest | undefined;
    if (!row) throw notFound('Money request');
    if (row.payer_id !== payer.userId) throw forbidden();
    if (row.status === 'pending' && row.expires_at <= now) {
      updateStatusIfPendingStmt.run('expired', now, requestId);
      throw unprocessable('This money request has expired');
    }
    if (row.status !== 'pending') {
      throw conflict(`Money request is already ${row.status}`);
    }

    const requesterMember = loadMember(row.requester_id);
    if (!requesterMember || requesterMember.teamId !== payer.teamId) {
      throw unprocessable('Requester is no longer in your team');
    }

    const from = getWallet(payer.userId);
    if (from.balance_paise < row.amount_paise) {
      throw unprocessable('Insufficient wallet balance');
    }
    const to = getWallet(row.requester_id);

    const claimed = updateStatusIfPendingStmt.run('paid', now, requestId);
    if (claimed.changes !== 1) throw conflict('Money request is already processed');

    const memo = row.memo || `Request #${row.id}`;
    const transferOutId = writeEntry({
      userId: payer.userId,
      amount: -row.amount_paise,
      balanceAfter: from.balance_paise - row.amount_paise,
      kind: 'transfer_out',
      refType: 'money_request',
      refId: row.id,
      memo: `Paid ${row.requester_name}: ${memo}`,
      createdBy: payer.userId,
    });
    writeEntry({
      userId: row.requester_id,
      amount: row.amount_paise,
      balanceAfter: to.balance_paise + row.amount_paise,
      kind: 'transfer_in',
      refType: 'money_request',
      refId: row.id,
      memo: `From ${payer.name}: ${memo}`,
      createdBy: payer.userId,
    });

    return { req: row, outId: transferOutId };
  });

  audit(payer, 'wallet.request_pay', 'money_request', requestId, { transferId: outId, amount: req.amount_paise });
  await notify(
    req.requester_id,
    'wallet.transfer',
    `${payer.name} paid your ${formatINR(req.amount_paise)} request`,
    req.memo,
    '/wallet',
  );
  await notify(
    payer.userId,
    'wallet.transfer',
    `You paid ${formatINR(req.amount_paise)} to ${req.requester_name}`,
    req.memo,
    '/wallet',
  );
  return getByIdStmt.get(requestId) as MoneyRequest;
}

export async function declineMoneyRequest(payer: Member, requestId: number) {
  const now = nowIso();
  const req = tx(() => {
    const row = getByIdStmt.get(requestId) as MoneyRequest | undefined;
    if (!row) throw notFound('Money request');
    if (row.payer_id !== payer.userId) throw forbidden();
    if (row.status === 'pending' && row.expires_at <= now) {
      updateStatusIfPendingStmt.run('expired', now, requestId);
      throw unprocessable('This money request has expired');
    }
    if (row.status !== 'pending') throw conflict(`Money request is already ${row.status}`);

    const res = updateStatusIfPendingStmt.run('declined', now, requestId);
    if (res.changes !== 1) throw conflict('Money request is already processed');
    return row;
  });

  audit(payer, 'wallet.request_decline', 'money_request', requestId, {});
  await notify(
    req.requester_id,
    'wallet.transfer',
    `${payer.name} declined your ${formatINR(req.amount_paise)} request`,
    req.memo,
    '/wallet',
  );
  await notify(
    payer.userId,
    'wallet.transfer',
    `You declined ${req.requester_name}'s ${formatINR(req.amount_paise)} request`,
    req.memo,
    '/wallet',
  );
  return getByIdStmt.get(requestId) as MoneyRequest;
}

export function cancelMoneyRequest(requester: Member, requestId: number) {
  const now = nowIso();
  tx(() => {
    const row = getByIdStmt.get(requestId) as MoneyRequest | undefined;
    if (!row) throw notFound('Money request');
    if (row.requester_id !== requester.userId) throw forbidden();
    if (row.status !== 'pending') throw conflict(`Money request is already ${row.status}`);
    const res = updateStatusIfPendingStmt.run('cancelled', now, requestId);
    if (res.changes !== 1) throw conflict('Money request is already processed');
  });

  audit(requester, 'wallet.request_cancel', 'money_request', requestId, {});
  return getByIdStmt.get(requestId) as MoneyRequest;
}
