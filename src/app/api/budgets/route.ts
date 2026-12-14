import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { badRequest } from '@/lib/core/errors';
import { handle, json, query, readJson } from '@/lib/core/http';
import { currentMonth, isMonth } from '@/lib/core/time';
import { listBudgets, saveBudget } from '@/lib/budgets/service';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const month = query(req, 'month') ?? currentMonth();
  if (!isMonth(month)) throw badRequest('month must be YYYY-MM');
  return json({ month, budgets: listBudgets(me, month) });
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json({ id: saveBudget(me, await readJson(req)) }, 201);
});
