import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { setMemberWithdrawalLimit } from '@/lib/wallet/service';

const schema = v.object({
  userId: v.number({ integer: true, positive: true }),
  dailyLimit: v.string({ min: 1, max: 20 }),
});

export const PUT = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const raw = await readJson<unknown>(req);
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const input = parse(schema, {
    ...body,
    dailyLimit: body.dailyLimit === undefined ? undefined : String(body.dailyLimit),
  });
  return json(setMemberWithdrawalLimit(me, input.userId, input.dailyLimit));
});
