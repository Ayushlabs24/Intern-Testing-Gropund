import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, type RouteContext } from '@/lib/core/http';
import { settleSplit } from '@/lib/wallet/splits';

export const POST = handle(async (_req: NextRequest, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  return json(await settleSplit(me, intParam((await params).id, 'id')));
});
