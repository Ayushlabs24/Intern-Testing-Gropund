import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, type RouteContext } from '@/lib/core/http';
import { deleteBudget } from '@/lib/budgets/service';

export const DELETE = handle(async (_req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  deleteBudget(me, intParam((await params).id, 'id'));
  return json({ ok: true });
});
