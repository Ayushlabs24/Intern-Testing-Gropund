import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { deleteExpense, getExpenseDetail, updateExpense } from '@/lib/expenses/service';

type Ctx = RouteContext<{ id: string }>;

export const GET = handle(async (_req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  return json(getExpenseDetail(me, intParam((await params).id, 'id')));
});

export const PATCH = handle(async (req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  return json(await updateExpense(me, intParam((await params).id, 'id'), await readJson(req)));
});

export const DELETE = handle(async (_req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  deleteExpense(me, intParam((await params).id, 'id'));
  return json({ ok: true });
});
