import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { parse, v } from '@/lib/core/validate';
import { createWebhook, listWebhooks } from '@/lib/webhooks/service';

export const GET = handle(async () => {
  const me = await requireMember();
  return json(listWebhooks(me));
});

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const { url } = parse(v.object({ url: v.string({ min: 8, max: 500 }) }), await readJson(req));
  return json(createWebhook(me, url), 201);
});
