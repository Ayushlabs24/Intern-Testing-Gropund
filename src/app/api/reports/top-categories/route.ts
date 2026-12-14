import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, query } from '@/lib/core/http';
import { currentMonth, monthBounds } from '@/lib/core/time';
import { parse, v } from '@/lib/core/validate';
import { topCategories } from '@/lib/reports/service';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const { first, last } = monthBounds(currentMonth());
  const input = parse(
    v.object({ from: v.date(), to: v.date(), limit: v.number({ integer: true, min: 1, max: 20 }).optional() }),
    { from: query(req, 'from') ?? first, to: query(req, 'to') ?? last, limit: query(req, 'limit') },
  );
  return json(topCategories(me, input.from, input.to, input.limit));
});
