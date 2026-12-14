import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, query } from '@/lib/core/http';
import { currentMonth } from '@/lib/core/time';
import { listAlerts } from '@/lib/budgets/alerts';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json(listAlerts(me.teamId, query(req, 'month') ?? currentMonth()));
});
