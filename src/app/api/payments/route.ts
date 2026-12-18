import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, query } from '@/lib/core/http';
import { listPayments } from '@/lib/payments/service';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json(listPayments(me, query(req, 'level')));
});
