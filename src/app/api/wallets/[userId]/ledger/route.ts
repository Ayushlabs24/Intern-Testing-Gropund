import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, query, type RouteContext } from '@/lib/core/http';
import { getTeamWallet } from '@/lib/wallet/service';

/** Any member's wallet and ledger. Used by admins on the Team page. */
export const GET = handle(async (req: NextRequest, { params }: RouteContext<{ userId: string }>) => {
  const me = await requireMember();
  const userId = intParam((await params).userId, 'userId');
  return json(getTeamWallet(me, userId, query(req, 'cursor')));
});
