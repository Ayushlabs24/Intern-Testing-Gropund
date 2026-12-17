import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { cancelMoneyRequest, declineMoneyRequest, payMoneyRequest } from '@/lib/wallet/requests';

const schema = v.object({
  action: v.string({ pattern: /^(pay|decline|cancel)$/ }),
});

export const POST = handle(async (req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  const id = intParam((await params).id, 'id');
  const { action } = parse(schema, await readJson(req));
  if (action === 'pay') return json(await payMoneyRequest(me, id));
  if (action === 'decline') return json(await declineMoneyRequest(me, id));
  return json(cancelMoneyRequest(me, id));
});
