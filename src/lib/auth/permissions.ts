import { forbidden } from '../core/errors';
import type { Role } from '../core/constants';
import type { Member } from './session';

const RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

export type Action =
  | 'expense.approve'
  | 'expense.reimburse'
  | 'expense.view_team'
  | 'wallet.topup'
  | 'wallet.view_team'
  | 'wallet.limit_set'
  | 'budget.manage'
  | 'report.view_team'
  | 'team.invite'
  | 'team.change_role'
  | 'team.remove_member'
  | 'audit.view';

const MIN_ROLE: Record<Action, Role> = {
  'expense.approve': 'admin',
  'expense.reimburse': 'admin',
  'expense.view_team': 'admin',
  'wallet.topup': 'admin',
  'wallet.view_team': 'admin',
  'wallet.limit_set': 'owner',
  'budget.manage': 'admin',
  'report.view_team': 'member',
  'team.invite': 'admin',
  'team.change_role': 'owner',
  'team.remove_member': 'owner',
  'audit.view': 'owner',
};

export function atLeast(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

export function can(member: Pick<Member, 'role'>, action: Action): boolean {
  return atLeast(member.role, MIN_ROLE[action]);
}

export function requirePermission(member: Pick<Member, 'role'>, action: Action): void {
  if (!can(member, action)) throw forbidden();
}

/** Throws unless `member` belongs to `teamId`. */
export function requireSameTeam(member: Pick<Member, 'teamId'>, teamId: number): void {
  if (member.teamId !== teamId) throw forbidden();
}
