import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { createRecurring, listRecurring } from '@/lib/recurring/service';

export const GET = handle(async () => {
  const me = await requireMember();
  return json(listRecurring(me));
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json({ id: createRecurring(me, await readJson(req)) }, 201);
});
