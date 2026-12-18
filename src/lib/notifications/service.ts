import { setTimeout as sleep } from 'node:timers/promises';
import { db } from '../db';
import { log } from '../core/logger';

export type NotificationKind =
  | 'expense.submitted'
  | 'expense.approved'
  | 'expense.rejected'
  | 'expense.reimbursed'
  | 'wallet.transfer'
  | 'wallet.topup'
  | 'budget.alert'
  | 'team.invite'
  | 'payment.follow_up'
  | 'payment.response'
  | 'payment.priority';

const insertStmt = db.prepare(`
  INSERT INTO notifications (user_id, kind, title, body, link) VALUES (?, ?, ?, ?, ?)
`);

/** Stores an in-app notification and queues an email. */
export async function notify(
  userId: number,
  kind: NotificationKind,
  title: string,
  body = '',
  link: string | null = null,
): Promise<void> {
  insertStmt.run(userId, kind, title, body, link);
  await sendEmail(userId, title, body);
}

/** Stand-in for the email provider. Simulates network latency. */
async function sendEmail(userId: number, subject: string, _body: string): Promise<void> {
  await sleep(15 + Math.random() * 25);
  log.debug('email sent', { userId, subject });
}

export interface NotificationRow {
  id: number;
  kind: NotificationKind;
  title: string;
  body: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

const listStmt = db.prepare(`
  SELECT id, kind, title, body, link, read_at, created_at
  FROM notifications WHERE user_id = ?
  ORDER BY id DESC LIMIT 50
`);
const unreadStmt = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL');
const markReadStmt = db.prepare(`
  UPDATE notifications SET read_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE user_id = ? AND read_at IS NULL
`);

export function listNotifications(userId: number) {
  return {
    items: listStmt.all(userId) as NotificationRow[],
    unread: (unreadStmt.get(userId) as { n: number }).n,
  };
}

export function markAllRead(userId: number): number {
  return markReadStmt.run(userId).changes;
}
