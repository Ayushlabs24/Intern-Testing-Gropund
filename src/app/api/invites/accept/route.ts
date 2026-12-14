import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE } from '@/lib/auth/session';
import { handle, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { acceptInvite } from '@/lib/teams/service';

const schema = v.object({ token: v.string({ min: 10, max: 200 }), name: v.string({ min: 2, max: 80 }) });

export const POST = handle(async (req: NextRequest) => {
  const { token, name } = parse(schema, await readJson(req));
  const userId = await acceptInvite(token, name);
  const res = NextResponse.json({ userId }, { status: 201 });
  res.cookies.set(SESSION_COOKIE, String(userId), { httpOnly: true, sameSite: 'lax', path: '/' });
  return res;
});
