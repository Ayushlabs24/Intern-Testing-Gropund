import { NextResponse, type NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { badRequest } from '@/lib/core/errors';
import { handle, intParam, json, query } from '@/lib/core/http';
import { currentMonth, isMonth } from '@/lib/core/time';
import { statementCsv, statementForActor } from '@/lib/wallet/service';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const month = query(req, 'month') ?? currentMonth();
  if (!isMonth(month)) throw badRequest('month must be YYYY-MM');

  const userIdParam = query(req, 'userId');
  const targetUserId = userIdParam ? intParam(userIdParam, 'userId') : me.userId;

  if (query(req, 'format') === 'csv') {
    const csv = statementCsv(me, targetUserId, month);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="statement-${month}.csv"`,
      },
    });
  }

  return json(statementForActor(me, targetUserId, month));
});
