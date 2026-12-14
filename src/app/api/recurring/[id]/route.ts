import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { deleteRecurring, setActive } from '@/lib/recurring/service';

type Ctx = RouteContext<{ id: string }>;

export const PATCH = handle(async (req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  const { active } = parse(v.object({ active: v.boolean() }), await readJson(req));
  setActive(me, intParam((await params).id, 'id'), active);
  return json({ ok: true });
});

export const DELETE = handle(async (_req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  deleteRecurring(me, intParam((await params).id, 'id'));
  return json({ ok: true });
});
