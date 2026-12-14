import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, query, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { createSplit, listSplits } from '@/lib/wallet/splits';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json(listSplits(me, query(req, 'sort')));
});

const schema = v.object({
  expenseId: v.number({ integer: true, positive: true }),
  participantIds: v.array(v.number({ integer: true, positive: true }), { min: 1, max: 20 }),
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const { expenseId, participantIds } = parse(schema, await readJson(req));
  return json(await createSplit(me, expenseId, participantIds), 201);
});
