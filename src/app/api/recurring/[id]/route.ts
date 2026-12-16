import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, intParam, json, readJson, type RouteContext } from '@/lib/core/http';
import { badRequest } from '@/lib/core/errors';
import { parse, v } from '@/lib/core/validate';
import { deleteRecurring, setActive, setEndDate, setPauseUntil, setSkipNextRun } from '@/lib/recurring/service';

type Ctx = RouteContext<{ id: string }>;

export const PATCH = handle(async (req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  const input = await readJson(req);
  const id = intParam((await params).id, 'id');
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const fields = Object.keys(input);
    if (fields.length !== 1) throw badRequest('Provide exactly one recurring expense action');
    if (fields[0] === 'active') setActive(me, id, parse(v.object({ active: v.boolean() }), input).active);
    else if (fields[0] === 'endOn') setEndDate(me, id, (input as { endOn: unknown }).endOn);
    else if (fields[0] === 'skipNextRun') setSkipNextRun(me, id, parse(v.object({ skipNextRun: v.boolean() }), input).skipNextRun);
    else if (fields[0] === 'pauseUntil') setPauseUntil(me, id, (input as { pauseUntil: unknown }).pauseUntil);
    else throw badRequest('Unknown recurring expense action');
  } else throw badRequest('Invalid recurring expense action');
  return json({ ok: true });
});

export const DELETE = handle(async (_req: NextRequest, { params }: Ctx) => {
  const me = await requireMember();
  deleteRecurring(me, intParam((await params).id, 'id'));
  return json({ ok: true });
});
