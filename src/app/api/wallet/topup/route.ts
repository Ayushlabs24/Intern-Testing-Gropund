import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { topUp } from '@/lib/wallet/service';

const schema = v.object({
  userId: v.number({ integer: true, positive: true }),
  amount: v.string({ min: 1, max: 20 }),
  memo: v.string({ max: 140 }).optional(),
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const body = await readJson<Record<string, unknown>>(req);
  const input = parse(schema, { ...body, amount: body.amount === undefined ? undefined : String(body.amount) });
  return json(await topUp(me, input.userId, input.amount, input.memo ?? ''), 201);
});
