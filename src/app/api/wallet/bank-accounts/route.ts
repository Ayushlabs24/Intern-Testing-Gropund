import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { addBankAccount, listBankAccounts } from '@/lib/wallet/bank';

export const GET = handle(async () => {
  const me = await requireMember();
  return json(listBankAccounts(me.userId));
});

const schema = v.object({
  holderName: v.string({ min: 2, max: 100 }),
  accountNumber: v.string({ min: 9, max: 24 }),
  ifsc: v.string({ pattern: /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/ }),
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const input = parse(schema, await readJson(req));
  return json(await addBankAccount(me.userId, input.holderName, input.accountNumber, input.ifsc), 201);
});
