import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { handle, json, readJson } from '@/lib/core/http';
import { verifyCaptureReview } from '@/lib/expenses/capture/service';

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  return json(await verifyCaptureReview(me, await readJson(req)));
});
