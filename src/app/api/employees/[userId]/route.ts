import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { getEmployeeDetail, updateProfile } from '@/lib/employees/service';

type Ctx = RouteContext<{ userId: string }>;

export const GET = handle(async (_req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  return json(getEmployeeDetail(me, intParam((await params).userId, 'userId')));
});

export const PATCH = handle(async (req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  return json(updateProfile(me, intParam((await params).userId, 'userId'), await readJson(req)));
});
