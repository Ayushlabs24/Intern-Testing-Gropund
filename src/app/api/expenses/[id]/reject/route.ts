import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { rejectExpense } from '@/lib/expenses/service';

export const POST = handle(async (req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  const id = intParam((await params).id, 'id');
  const { note } = await readJson<{ note?: string }>(req);
  return json(await rejectExpense(me, id, String(note ?? '')));
});
