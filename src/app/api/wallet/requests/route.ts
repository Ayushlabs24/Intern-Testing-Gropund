import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { createMoneyRequest, listMoneyRequests } from '@/lib/wallet/requests';

export const GET = handle(async () => {
  const me = await requireMember();
  return json(listMoneyRequests(me));
});

const schema = v.object({
  toEmail: v.email(),
  amount: v.string({ min: 1, max: 20 }),
  memo: v.string({ max: 140 }).optional(),
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const raw = await readJson<unknown>(req);
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const input = parse(schema, { ...body, amount: body.amount === undefined ? undefined : String(body.amount) });
  return json(await createMoneyRequest(me, input.toEmail, input.amount, input.memo ?? ''), 201);
});
