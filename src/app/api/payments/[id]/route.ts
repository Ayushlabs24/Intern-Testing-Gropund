import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, type RouteContext } from '@/lib/core/http';
import { getPaymentDetail } from '@/lib/payments/service';

export const GET = handle(async (_req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  return json(getPaymentDetail(me, intParam((await params).id, 'id')));
});
