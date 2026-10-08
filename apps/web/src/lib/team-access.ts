// Team-scoped access (2026-10-02-organization-teams-design, phase 2) -- the team-side twin of
// lib/project-access.ts. Same contract: the first statement of every team-scoped action and
// page; a team the caller is not in answers exactly like a team that does not exist.
import 'server-only';
import { notFound } from 'next/navigation';
import { ForbiddenError, requirePageSession, requireSession, type SessionUser } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { BusinessError } from '@/lib/spec-write/errors';
import { TEAM_ERROR, type TeamErrorCode } from '@/lib/team-errors';

export const TEAM_NOT_FOUND_ERROR = 'not found -- that team does not exist, or you are not in it';

export class TeamNotFoundError extends BusinessError {
  constructor() {
    super(TEAM_NOT_FOUND_ERROR);
    this.name = 'TeamNotFoundError';
  }
}

/** member: may see the team. lead: may manage its non-lead members. admin: org admin only. */
export type TeamNeed = 'member' | 'lead' | 'admin';

export interface TeamAccess {
  teamId: string;
  /** Lead of this team, or admin. */
  canManage: boolean;
  isAdmin: boolean;
}

export async function authorizeTeamFor(user: SessionUser, teamId: string, need: TeamNeed = 'member'): Promise<TeamAccess> {
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true } });
  if (!team) throw new TeamNotFoundError();
  if (user.role === 'admin') return { teamId, canManage: true, isAdmin: true };
  const membership = await prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId: user.id } }, select: { isLead: true } });
  if (!membership) throw new TeamNotFoundError();
  if (need === 'admin' || (need === 'lead' && !membership.isLead)) throw new ForbiddenError();
  return { teamId, canManage: membership.isLead, isAdmin: false };
}

export async function authorizeTeam(teamId: string, need: TeamNeed = 'member'): Promise<{ user: SessionUser; team: TeamAccess }> {
  const user = await requireSession();
  return { user, team: await authorizeTeamFor(user, teamId, need) };
}

export type TeamAuthorized = { ok: true; user: SessionUser; team: TeamAccess } | { ok: false; error: TeamErrorCode };

export async function tryAuthorizeTeam(teamId: string, need: TeamNeed = 'member'): Promise<TeamAuthorized> {
  try {
    const { user, team } = await authorizeTeam(teamId, need);
    return { ok: true, user, team };
  } catch (error) {
    if (error instanceof TeamNotFoundError) return { ok: false, error: TEAM_ERROR.notFound };
    if (error instanceof ForbiddenError) return { ok: false, error: TEAM_ERROR.forbidden };
    throw error;
  }
}

/** For /teams/[teamId]: signed-out -> sign-in, not in the team -> 404. */
export async function requireTeamPage(teamId: string): Promise<{ user: SessionUser; team: TeamAccess }> {
  const user = await requirePageSession();
  try {
    return { user, team: await authorizeTeamFor(user, teamId) };
  } catch (error) {
    if (error instanceof TeamNotFoundError) notFound();
    throw error;
  }
}

/** Teams a new project may be created for: every team for an admin, else the teams the user leads. */
export async function teamsForProjectCreation(user: SessionUser): Promise<{ id: string; name: string }[]> {
  if (user.role === 'admin') return prisma.team.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } });
  const led = await prisma.teamMember.findMany({
    where: { userId: user.id, isLead: true },
    select: { team: { select: { id: true, name: true } } },
    orderBy: { team: { name: 'asc' } },
  });
  return led.map((m) => m.team);
}
