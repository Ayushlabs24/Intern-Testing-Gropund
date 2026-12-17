import type { NextRequest } from 'next/server';
import { requireMember, type Member } from '@/lib/auth/session';
import { badRequest } from '@/lib/core/errors';
import { handle, query } from '@/lib/core/http';
import { currentMonth, isMonth } from '@/lib/core/time';
import { monthlyReportCsv } from '@/lib/reports/csv';

/** Build the download handler with an injectable session lookup for route tests. */
export function createReportExportHandler(getMember: () => Promise<Member> = requireMember) {
  return handle(async (req: NextRequest) => {
    const member = await getMember();
    const month = query(req, 'month') ?? currentMonth();
    if (!isMonth(month)) throw badRequest('month must be YYYY-MM');

    return new Response(monthlyReportCsv(member, month), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="ledgerly-report-${month}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}
