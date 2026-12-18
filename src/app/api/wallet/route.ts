import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, query } from '@/lib/core/http';
import { getBalance, getLedger, getWithdrawalLimitStatus } from '@/lib/wallet/service';

/** The signed-in member's wallet, daily withdrawal status, and latest ledger entries. */
export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json({
    balancePaise: getBalance(me.userId),
    withdrawalStatus: getWithdrawalLimitStatus(me.userId),
    ledger: getLedger(me.userId, query(req, 'cursor')),
  });
});
