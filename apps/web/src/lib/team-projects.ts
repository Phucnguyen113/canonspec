import 'server-only';
import { TEAM_GRANTABLE_ROLES } from '@screen-spec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { accessibleProjectIds } from '@/lib/project-access';

/**
 * The team page's Projects section. Read-only data: every change goes through
 * setProjectTeamRoles / removeProjectTeam, which authorize maintainer on the project themselves.
 * `canManage` and `attachable` only decide which controls to show. The caller has already passed
 * requireTeamPage(teamId).
 */
export async function loadTeamProjects(user: SessionUser, teamId: string) {
  const [grants, maintained] = await Promise.all([
    prisma.projectTeamGrant.findMany({ where: { teamId }, orderBy: { project: { name: 'asc' } }, select: { roles: true, project: { select: { id: true, name: true } } } }),
    accessibleProjectIds(user, ['maintainer']),
  ]);
  const manages = (projectId: string) => maintained === 'all' || maintained.includes(projectId);
  const granted = new Set(grants.map((g) => g.project.id));
  const candidates = await prisma.project.findMany({
    where: maintained === 'all' ? { id: { notIn: [...granted] } } : { id: { in: maintained.filter((id) => !granted.has(id)) } },
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  });
  return {
    grants: grants.map((g) => ({
      projectId: g.project.id,
      name: g.project.name,
      // A team grant carries only editor/reviewer; a tampered row never shows anything else.
      roles: TEAM_GRANTABLE_ROLES.filter((r) => g.roles.includes(r)),
      canManage: manages(g.project.id),
    })),
    attachable: candidates,
  };
}
