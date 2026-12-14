import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { createExpense, listExpenses } from '@/lib/expenses/service';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const raw = Object.fromEntries(req.nextUrl.searchParams.entries());
  for (const k of Object.keys(raw)) if (raw[k] === '') delete raw[k];
  return json(listExpenses(me, raw));
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json(await createExpense(me, await readJson(req)), 201);
});
