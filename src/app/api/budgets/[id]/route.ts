import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { deleteBudget, setBudgetRollover } from '@/lib/budgets/service';

export const PATCH = handle(async (req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  const result = setBudgetRollover(me, intParam((await params).id, 'id'), await readJson(req));
  return json(result);
});

export const DELETE = handle(async (_req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  deleteBudget(me, intParam((await params).id, 'id'));
  return json({ ok: true });
});
