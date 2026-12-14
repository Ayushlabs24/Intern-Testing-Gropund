import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { createInvite } from '@/lib/teams/service';

const schema = v.object({ email: v.email(), role: v.oneOf(['member', 'admin'] as const) });

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const { email, role } = parse(schema, await readJson(req));
  const invite = createInvite(me, email, role);
  return json({ ...invite, link: `/join?token=${invite.token}` }, 201);
});
