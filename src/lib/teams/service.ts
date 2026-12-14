import crypto from 'node:crypto';
import { db, nowIso, tx } from '../db';
import { audit } from '../audit/log';
import { requirePermission } from '../auth/permissions';
import { loadMember, type Member } from '../auth/session';
import { badRequest, conflict, forbidden, notFound } from '../core/errors';
import type { Role } from '../core/constants';
import { notify } from '../notifications/service';

export interface TeamMemberRow {
  userId: number;
  name: string;
  email: string;
  role: Role;
  joinedAt: string;
  balancePaise: number;
  pendingClaims: number;
}

const membersStmt = db.prepare(`
  SELECT u.id AS userId, u.name, u.email, m.role, m.joined_at AS joinedAt,
         COALESCE(w.balance_paise, 0) AS balancePaise,
         (SELECT COUNT(*) FROM expenses e WHERE e.user_id = u.id AND e.status = 'submitted') AS pendingClaims
  FROM team_members m
  JOIN users u ON u.id = m.user_id
  LEFT JOIN wallets w ON w.user_id = u.id
  WHERE m.team_id = ?
  ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name
`);

const teamStmt = db.prepare('SELECT id, name, created_at FROM teams WHERE id = ?');

export function getTeam(teamId: number) {
  return teamStmt.get(teamId) as { id: number; name: string; created_at: string } | undefined;
}

export function listMembers(teamId: number): TeamMemberRow[] {
  return membersStmt.all(teamId) as TeamMemberRow[];
}

const adminsStmt = db.prepare(`SELECT user_id FROM team_members WHERE team_id = ? AND role IN ('admin', 'owner')`);
export function teamApproverIds(teamId: number): number[] {
  return (adminsStmt.all(teamId) as { user_id: number }[]).map((r) => r.user_id);
}

// ---------------------------------------------------------------------------
// Invites
// ---------------------------------------------------------------------------

const INVITE_TTL_DAYS = 7;

const existingUserStmt = db.prepare('SELECT id FROM users WHERE email = ?');
const openInviteStmt = db.prepare(`
  SELECT id FROM invites WHERE team_id = ? AND email = ? AND accepted_at IS NULL AND expires_at > ?
`);
const insertInviteStmt = db.prepare(`
  INSERT INTO invites (team_id, email, role, token, invited_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)
`);
const listInvitesStmt = db.prepare(`
  SELECT i.id, i.email, i.role, i.expires_at, i.created_at, u.name AS invited_by_name
  FROM invites i JOIN users u ON u.id = i.invited_by
  WHERE i.team_id = ? AND i.accepted_at IS NULL AND i.expires_at > ?
  ORDER BY i.created_at DESC
`);

export function listOpenInvites(teamId: number) {
  return listInvitesStmt.all(teamId, nowIso());
}

export function createInvite(actor: Member, email: string, role: 'member' | 'admin') {
  requirePermission(actor, 'team.invite');
  if (role === 'admin' && actor.role !== 'owner') throw forbidden('Only owners can invite admins');
  if (existingUserStmt.get(email)) throw conflict('That person already has an account');
  if (openInviteStmt.get(actor.teamId, email, nowIso())) throw conflict('An invite is already pending for that email');

  const token = crypto.randomBytes(24).toString('base64url');
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000).toISOString();
  const info = insertInviteStmt.run(actor.teamId, email, role, token, actor.userId, expiresAt);
  audit(actor, 'team.invite', 'invite', Number(info.lastInsertRowid), { email, role });
  return { id: Number(info.lastInsertRowid), token, expiresAt };
}

const inviteByTokenStmt = db.prepare('SELECT * FROM invites WHERE token = ?');
const insertUserStmt = db.prepare('INSERT INTO users (name, email) VALUES (?, ?)');
const insertMemberStmt = db.prepare('INSERT INTO team_members (user_id, team_id, role) VALUES (?, ?, ?)');
const insertWalletStmt = db.prepare('INSERT INTO wallets (user_id, balance_paise) VALUES (?, 0)');
const acceptInviteStmt = db.prepare('UPDATE invites SET accepted_at = ? WHERE id = ?');

export async function acceptInvite(token: string, name: string): Promise<number> {
  const invite = inviteByTokenStmt.get(token) as
    | { id: number; team_id: number; email: string; role: Role; invited_by: number; expires_at: string; accepted_at: string | null }
    | undefined;
  if (!invite) throw notFound('Invite');
  if (invite.accepted_at) throw conflict('This invite has already been used');
  if (invite.expires_at <= nowIso()) throw badRequest('This invite has expired');

  const userId = tx(() => {
    const id = Number(insertUserStmt.run(name, invite.email).lastInsertRowid);
    insertMemberStmt.run(id, invite.team_id, invite.role);
    insertWalletStmt.run(id);
    acceptInviteStmt.run(nowIso(), invite.id);
    return id;
  });

  audit({ teamId: invite.team_id, userId }, 'team.join', 'user', userId, { via: 'invite' });
  await notify(invite.invited_by, 'team.invite', `${name} joined your team`);
  return userId;
}

// ---------------------------------------------------------------------------
// Roles and removal
// ---------------------------------------------------------------------------

const ownerCountStmt = db.prepare(`SELECT COUNT(*) AS n FROM team_members WHERE team_id = ? AND role = 'owner'`);
const setRoleStmt = db.prepare('UPDATE team_members SET role = ? WHERE user_id = ?');
const removeMemberStmt = db.prepare('DELETE FROM team_members WHERE user_id = ?');
const balanceStmt = db.prepare('SELECT balance_paise FROM wallets WHERE user_id = ?');
const openClaimsStmt = db.prepare(`
  SELECT COUNT(*) AS n FROM expenses WHERE user_id = ? AND status IN ('submitted', 'approved')
`);

function loadTeammate(actor: Member, userId: number): Member {
  const target = loadMember(userId);
  if (!target || target.teamId !== actor.teamId) throw notFound('Member');
  return target;
}

export function changeRole(actor: Member, userId: number, role: Role): void {
  requirePermission(actor, 'team.change_role');
  const target = loadTeammate(actor, userId);
  if (target.role === role) return;

  if (target.role === 'owner' && (ownerCountStmt.get(actor.teamId) as { n: number }).n <= 1) {
    throw conflict('A team needs at least one owner');
  }
  setRoleStmt.run(role, userId);
  audit(actor, 'team.change_role', 'user', userId, { from: target.role, to: role });
}

export function removeMember(actor: Member, userId: number): void {
  requirePermission(actor, 'team.remove_member');
  if (userId === actor.userId) throw badRequest('You cannot remove yourself');
  const target = loadTeammate(actor, userId);
  if (target.role === 'owner') throw conflict('Transfer ownership before removing an owner');

  const balance = (balanceStmt.get(userId) as { balance_paise: number } | undefined)?.balance_paise ?? 0;
  if (balance > 0) throw conflict('Settle this member’s wallet balance before removing them');
  if ((openClaimsStmt.get(userId) as { n: number }).n > 0) {
    throw conflict('This member has claims awaiting approval or reimbursement');
  }

  removeMemberStmt.run(userId);
  audit(actor, 'team.remove_member', 'user', userId, { name: target.name });
}
