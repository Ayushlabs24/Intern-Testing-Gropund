import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { currentMonth, isMonth } from '@/lib/core/time';
import { badRequest } from '@/lib/core/errors';
import { handle, intParam, json, query, type RouteContext } from '@/lib/core/http';
import { employeeCalendar } from '@/lib/employees/service';

type Ctx = RouteContext<{ userId: string }>;

export const GET = handle(async (req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  const month = query(req, 'month') ?? currentMonth();
  if (!isMonth(month)) throw badRequest('month must be YYYY-MM');
  return json(employeeCalendar(me, intParam((await params).userId, 'userId'), month));
});
