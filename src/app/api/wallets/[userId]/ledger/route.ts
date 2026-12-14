import type { NextRequest } from 'next/server';
import { requirePermission, requireSameTeam } from '@/lib/auth/permissions';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, query, type RouteContext } from '@/lib/core/http';
import { getBalance, getLedger } from '@/lib/wallet/service';

/**
 * Any member's wallet and ledger. Used by admins on the Team page.
 * `teamId` defaults to the caller's team.
 */
export const GET = handle(async (req: NextRequest, { params }: RouteContext<{ userId: string }>) => {
  const me = await requireMember();
  const userId = intParam((await params).userId, 'userId');
  const teamId = intParam(query(req, 'teamId') ?? String(me.teamId), 'teamId');

  if (userId !== me.userId) {
    requirePermission(me, 'wallet.view_team');
    requireSameTeam(me, teamId);
  }

  return json({ userId, balancePaise: getBalance(userId), ledger: getLedger(userId, query(req, 'cursor')) });
});
