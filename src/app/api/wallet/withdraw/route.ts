import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { withdraw } from '@/lib/wallet/service';

const schema = v.object({
  amount: v.string({ min: 1, max: 20 }),
  bankAccountId: v.number({ integer: true, positive: true }),
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const raw = await readJson<unknown>(req);
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const input = parse(schema, { ...body, amount: body.amount === undefined ? undefined : String(body.amount) });
  return json(await withdraw(me, input.amount, input.bankAccountId), 201);
});
