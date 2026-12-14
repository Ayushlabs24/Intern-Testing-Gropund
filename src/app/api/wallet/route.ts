import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, query } from '@/lib/core/http';
import { getBalance, getLedger } from '@/lib/wallet/service';

/** The signed-in member's wallet and the latest ledger entries. */
export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json({ balancePaise: getBalance(me.userId), ledger: getLedger(me.userId, query(req, 'cursor')) });
});
