import { cookies } from 'next/headers';
import { db } from '../db';
import { forbidden, unauthorized } from '../core/errors';
import type { Role } from '../core/constants';

export const SESSION_COOKIE = 'uid';

export interface Member {
  userId: number;
  teamId: number;
  role: Role;
  name: string;
  email: string;
}

const memberStmt = db.prepare(`
  SELECT u.id AS userId, m.team_id AS teamId, m.role, u.name, u.email
  FROM users u JOIN team_members m ON m.user_id = u.id
  WHERE u.id = ?
`);

/**
 * Demo auth: the user picks who they are from the switcher and we keep the id
 * in an httpOnly cookie. Swap for real auth before going public.
 */
export async function getSessionUserId(): Promise<number | null> {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const id = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function loadMember(userId: number): Member | undefined {
  return memberStmt.get(userId) as Member | undefined;
}

/** The signed-in user and their team membership. Throws 401/403. */
export async function requireMember(): Promise<Member> {
  const userId = await getSessionUserId();
  if (!userId) throw unauthorized();
  const member = loadMember(userId);
  if (!member) throw forbidden('You are not a member of any team');
  return member;
}
