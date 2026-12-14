import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { badRequest } from '@/lib/core/errors';
import { handle, json } from '@/lib/core/http';
import { importExpensesCsv, importHistory } from '@/lib/expenses/import';

/** POST raw CSV (content-type: text/csv). */
export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  if (!req.headers.get('content-type')?.includes('text/csv')) throw badRequest('Send the file as text/csv');
  const csv = await req.text();
  return json(importExpensesCsv(me, csv), 201);
});

export const GET = handle(async () => {
  const me = await requireMember();
  return json(importHistory(me.teamId));
});
