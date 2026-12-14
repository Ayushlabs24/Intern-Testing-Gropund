import { can } from '@/lib/auth/permissions';
import { requireMember } from '@/lib/auth/session';
import { handle, json } from '@/lib/core/http';
import { getTeam, listMembers, listOpenInvites } from '@/lib/teams/service';

export const GET = handle(async () => {
  const me = await requireMember();
  return json({
    team: getTeam(me.teamId),
    members: listMembers(me.teamId).map((m) =>
      can(me, 'wallet.view_team') || m.userId === me.userId ? m : { ...m, balancePaise: null, pendingClaims: null },
    ),
    invites: can(me, 'team.invite') ? listOpenInvites(me.teamId) : [],
  });
});
