import { db } from '../db';
import type { Member } from '../auth/session';

const insertStmt = db.prepare(`
  INSERT INTO audit_log (team_id, actor_id, action, entity, entity_id, details)
  VALUES (?, ?, ?, ?, ?, ?)
`);

export function audit(
  actor: Pick<Member, 'teamId' | 'userId'>,
  action: string,
  entity: string,
  entityId: number | null,
  details: Record<string, unknown> = {},
): void {
  insertStmt.run(actor.teamId, actor.userId, action, entity, entityId, JSON.stringify(details));
}

export interface AuditRow {
  id: number;
  actor_id: number;
  actor_name: string;
  action: string;
  entity: string;
  entity_id: number | null;
  details: string;
  created_at: string;
}

const listStmt = db.prepare(`
  SELECT a.*, u.name AS actor_name
  FROM audit_log a JOIN users u ON u.id = a.actor_id
  WHERE a.team_id = ? AND (? IS NULL OR a.id < ?)
  ORDER BY a.id DESC
  LIMIT ?
`);

export function listAudit(teamId: number, beforeId: number | null, limit = 50): AuditRow[] {
  return listStmt.all(teamId, beforeId, beforeId, limit) as AuditRow[];
}
