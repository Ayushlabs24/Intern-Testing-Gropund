import type { NextRequest } from 'next/server';
import { requireMember } from '@/lib/auth/session';
import { badRequest } from '@/lib/core/errors';
import { handle, json } from '@/lib/core/http';
import { createCapture } from '@/lib/expenses/capture/service';

export const POST = handle(async (req: NextRequest) => {
  const me = await requireMember();
  const form = await req.formData().catch(() => {
    throw badRequest('Upload a receipt file');
  });
  const file = form.get('file');
  const kind = String(form.get('kind') ?? '');
  if (!(file instanceof File)) throw badRequest('Upload a receipt file');

  const buffer = Buffer.from(await file.arrayBuffer());
  const review = await createCapture(me, {
    kind,
    fileName: file.name || 'receipt',
    mime: file.type || 'application/octet-stream',
    buffer,
  });
  return json(review, 201);
});
