import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { askAssistant, assistantMeta } from '@/lib/assistant/ask';

export const maxDuration = 180;
export const dynamic = 'force-dynamic';

export const GET = handle(async () => {
  const me = await requireMember();
  return json(await assistantMeta(me));
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const body = (await readJson(req)) as { question?: unknown };
  return json(await askAssistant(me, String(body.question ?? '')));
});
