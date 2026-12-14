import { requireMember } from '@/lib/auth/session';
import { handle, json } from '@/lib/core/http';
import { listNotifications, markAllRead } from '@/lib/notifications/service';

export const GET = handle(async () => {
  const me = await requireMember();
  return json(listNotifications(me.userId));
});

/** Mark everything as read. */
export const POST = handle(async () => {
  const me = await requireMember();
  return json({ updated: markAllRead(me.userId) });
});
