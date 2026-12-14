import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { getSessionUserId, loadMember, SESSION_COOKIE } from '@/lib/auth/session';
import { notFound } from '@/lib/core/errors';
import { handle, readJson } from '@/lib/core/http';
import { db } from '@/lib/db';
import { getTeam } from '@/lib/teams/service';

const usersStmt = db.prepare(`
  SELECT u.id, u.name, u.email, m.role, t.name AS team
  FROM users u JOIN team_members m ON m.user_id = u.id JOIN teams t ON t.id = m.team_id
  ORDER BY t.id, CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name
`);

/** Current user (if any) plus everyone you can switch to in the demo. */
export const GET = handle(async () => {
  const userId = await getSessionUserId();
  const member = userId ? loadMember(userId) ?? null : null;
  return NextResponse.json({
    me: member ? { ...member, team: getTeam(member.teamId)?.name } : null,
    users: usersStmt.all(),
  });
});

/** Demo sign-in: switch to another user. */
export const POST = handle(async (req: NextRequest) => {
  const { userId } = await readJson<{ userId?: number }>(req);
  if (!userId || !loadMember(Number(userId))) throw notFound('User');
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, String(userId), { httpOnly: true, sameSite: 'lax', path: '/' });
  return res;
});
