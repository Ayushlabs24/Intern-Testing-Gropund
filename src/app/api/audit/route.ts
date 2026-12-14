import type { NextRequest } from 'next/server';
import { listAudit } from '@/lib/audit/log';
import { requirePermission } from '@/lib/auth/permissions';
import { requireMember } from '@/lib/auth/session';
import { handle, json, query } from '@/lib/core/http';

export const GET = handle(async (req: NextRequest) => {
  const me = await requireMember();
  requirePermission(me, 'audit.view');
  const before = query(req, 'before');
  return json(listAudit(me.teamId, before ? Number(before) : null));
});
