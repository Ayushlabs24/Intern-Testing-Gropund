import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, type RouteContext } from '@/lib/core/http';
import { cancelScheduledTransfer } from '@/lib/wallet/scheduled';

export const DELETE = handle(async (_req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  const id = intParam((await params).id, 'id');
  return json(cancelScheduledTransfer(me, id));
});
