import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { createSubscription, listSubscriptions } from '@/lib/employees/service';

export const GET = handle(async () => {
  const me = await requireMember();
  return json(listSubscriptions(me));
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json(createSubscription(me, await readJson(req)), 201);
});
