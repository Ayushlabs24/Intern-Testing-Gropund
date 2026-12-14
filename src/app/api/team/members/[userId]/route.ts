import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { ROLES } from '@/lib/core/constants';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { changeRole, removeMember } from '@/lib/teams/service';

type Ctx = RouteContext<{ userId: string }>;

export const PATCH = handle(async (req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  const userId = intParam((await params).userId, 'userId');
  const { role } = parse(v.object({ role: v.oneOf(ROLES) }), await readJson(req));
  changeRole(me, userId, role);
  return json({ ok: true });
});

export const DELETE = handle(async (_req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  removeMember(me, intParam((await params).userId, 'userId'));
  return json({ ok: true });
});
