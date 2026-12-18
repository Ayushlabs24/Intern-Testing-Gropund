import { requireMember } from '@/lib/auth/session';
import { handle, intParam, type RouteContext } from '@/lib/core/http';
import { getCaptureFile } from '@/lib/expenses/capture/service';

export const GET = handle(async (_req, { params }: RouteContext<{ id: string }>) => {
  const me = await requireMember();
  const file = getCaptureFile(me, intParam((await params).id, 'id'));
  return new Response(new Uint8Array(file.buffer), {
    headers: {
      'content-type': file.mime,
      'content-disposition': `inline; filename="${file.fileName.replace(/"/g, '')}"`,
      'cache-control': 'private, max-age=60',
    },
  });
});
