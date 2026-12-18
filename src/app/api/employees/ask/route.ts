import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { askEmployees } from '@/lib/employees/ask';

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const body = (await readJson(req)) as { question?: unknown };
  return json(await askEmployees(me, String(body.question ?? '')));
});
