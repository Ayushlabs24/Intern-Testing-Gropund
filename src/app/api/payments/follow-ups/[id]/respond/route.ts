import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { respondToFollowUp } from '@/lib/payments/service';

export const POST = handle(async (req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  return json(await respondToFollowUp(me, intParam((await params).id, 'id'), await readJson(req)));
});
