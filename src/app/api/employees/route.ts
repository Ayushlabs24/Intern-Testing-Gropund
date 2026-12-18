import { requireMember } from '@/lib/auth/session';
import { handle, json } from '@/lib/core/http';
import { listEmployees, listSubscriptions, unnecessarySubscriptions } from '@/lib/employees/service';

export const GET = handle(async () => {
  const me = await requireMember();
  return json({
    employees: listEmployees(me),
    subscriptions: listSubscriptions(me),
    unusedSubscriptions: unnecessarySubscriptions(me),
  });
});
