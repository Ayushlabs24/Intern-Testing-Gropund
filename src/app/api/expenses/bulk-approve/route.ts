import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { bulkApprove } from '@/lib/expenses/service';

const schema = v.object({
  ids: v.array(v.number({ integer: true, positive: true }), { min: 1, max: 100 }),
  note: v.string({ max: 500 }).optional(),
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const { ids, note } = parse(schema, await readJson(req));
  return json(await bulkApprove(me, ids, note ?? null));
});
