import type { NextRequest } from 'next/server';
import { requireMember, type Member } from '@/lib/auth/session';
import { badRequest } from '@/lib/core/errors';
import { handle, json, query } from '@/lib/core/http';
import { currentMonth, isMonth } from '@/lib/core/time';
import { yearOverYear } from '@/lib/reports/service';

/** Allow route tests to provide a member while using normal authentication in production. */
export function createYearOverYearHandler(getMember: () => Promise<Member> = requireMember) {
  return handle(async (req: NextRequest) => {
    const member = await getMember();
    const month = query(req, 'month') ?? currentMonth();
    if (!isMonth(month)) throw badRequest('month must be YYYY-MM');
    return json(yearOverYear(member, month));
  });
}
