import { requireMember } from '@/lib/auth/session';
import { handle, intParam, type RouteContext } from '@/lib/core/http';
import { getExpenseDetail } from '@/lib/expenses/service';
import { getExpenseReceipt } from '@/lib/expenses/capture/service';

export const GET = handle(async (_req, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  const expenseId = intParam((await params).id, 'id');
  getExpenseDetail(me, expenseId);
  const file = getExpenseReceipt(me, expenseId);
  return new Response(new Uint8Array(file.buffer), {
    headers: {
      'content-type': file.mime,
      'content-disposition': `inline; filename="${file.fileName.replace(/"/g, '')}"`,
      'cache-control': 'private, max-age=60',
    },
  });
});
