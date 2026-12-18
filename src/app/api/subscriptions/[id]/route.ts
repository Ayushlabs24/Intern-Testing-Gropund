import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { updateSubscription } from '@/lib/employees/service';

type Ctx = RouteContext<{ id: string }>;

export const PATCH = handle(async (req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  return json(updateSubscription(me, intParam((await params).id, 'id'), await readJson(req)));
});
