import crypto from 'node:crypto';
import { audit } from '../audit/log';
import { requirePermission } from '../auth/permissions';
import type { Member } from '../auth/session';
import { badRequest, notFound } from '../core/errors';
import { log } from '../core/logger';
import { db } from '../db';

export const WEBHOOK_EVENTS = ['budget.alert'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface Webhook {
  id: number;
  team_id: number;
  url: string;
  secret: string;
  events: string;
  created_by: number;
  last_status: number | null;
  created_at: string;
}

const insertStmt = db.prepare('INSERT INTO webhooks (team_id, url, secret, created_by) VALUES (?, ?, ?, ?)');
const listStmt = db.prepare('SELECT * FROM webhooks WHERE team_id = ? ORDER BY id');
const getStmt = db.prepare('SELECT * FROM webhooks WHERE id = ? AND team_id = ?');
const deleteStmt = db.prepare('DELETE FROM webhooks WHERE id = ?');
const statusStmt = db.prepare('UPDATE webhooks SET last_status = ? WHERE id = ?');

function assertValidUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badRequest('Enter a valid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw badRequest('Webhook URLs must use http or https');
  return url;
}

export function createWebhook(actor: Member, rawUrl: string) {
  requirePermission(actor, 'budget.manage');
  const url = assertValidUrl(rawUrl);
  const secret = crypto.randomBytes(24).toString('hex');
  const id = Number(insertStmt.run(actor.teamId, url.toString(), secret, actor.userId).lastInsertRowid);
  audit(actor, 'webhook.create', 'webhook', id, { url: url.toString() });
  return { id, url: url.toString(), secret };
}

export function listWebhooks(member: Member): Webhook[] {
  return listStmt.all(member.teamId) as Webhook[];
}

export function deleteWebhook(actor: Member, id: number): void {
  requirePermission(actor, 'budget.manage');
  if (!getStmt.get(id, actor.teamId)) throw notFound('Webhook');
  deleteStmt.run(id);
  audit(actor, 'webhook.delete', 'webhook', id);
}

/** HMAC-SHA256 so receivers can check the request really came from us. */
export function sign(secret: string, payload: unknown): string {
  return crypto.createHmac('sha256', secret).update(JSON.stringify(payload)).digest('hex');
}

async function post(hook: Webhook, event: WebhookEvent, data: Record<string, unknown>) {
  const payload = { event, data };
  const res = await fetch(hook.url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-ledgerly-event': event,
      'x-ledgerly-signature': sign(hook.secret, payload),
    },
    body: JSON.stringify({ ...payload, sentAt: new Date().toISOString() }),
  });
  statusStmt.run(res.status, hook.id);
  return res;
}

/** Sends `event` to every webhook the team has registered. Failures are logged, never thrown. */
export async function deliver(teamId: number, event: WebhookEvent, data: Record<string, unknown>): Promise<void> {
  for (const hook of listStmt.all(teamId) as Webhook[]) {
    try {
      const res = await post(hook, event, data);
      if (!res.ok) log.warn('webhook rejected', { hook: hook.id, status: res.status });
    } catch (err) {
      log.warn('webhook failed', { hook: hook.id, err });
      statusStmt.run(0, hook.id);
    }
  }
}

/** Sends a sample event so admins can check their endpoint, and shows what it replied. */
export async function testWebhook(actor: Member, id: number) {
  requirePermission(actor, 'budget.manage');
  const hook = getStmt.get(id, actor.teamId) as Webhook | undefined;
  if (!hook) throw notFound('Webhook');
  const res = await post(hook, 'budget.alert', { test: true, category: 'Food', threshold: 80 });
  const body = await res.text();
  return { status: res.status, body: body.slice(0, 2000) };
}
