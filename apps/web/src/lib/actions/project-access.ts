'use server';

// Managing who can reach a project (2026-10-02-organization-teams-design, phase 1). Maintainers
// and admins only. Every grant change on a project takes that Project row's lock first, so the
// "at least one maintainer" check and the write it guards are atomic against a concurrent change
// to a DIFFERENT member's grant -- without the lock, two maintainers demoting each other would
// each see the other still holding the role and both succeed (same race as last-admin protection
// in admin-users.ts, closed the same way: lock a shared row, not the target row).
import { revalidatePath } from 'next/cache';
import { normalizeGrantRoles, normalizeTeamGrantRoles, type GrantableRole, type TeamGrantableRole } from '@screen-spec/shared';
import { lockActiveUser } from '@/lib/org-users-core';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { ACCESS_ERROR } from '@/lib/project-access-errors';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import { tryAuthorize } from '@/lib/project-access';
import type { ActionResult } from '@/lib/spec-write/action-result';
import { withUsage } from '@/lib/usage/with-usage';

export interface ProjectMemberRow {
  userId: string;
  name: string | null;
  githubLogin: string | null;
  roles: GrantableRole[];
}

/** tryAuthorize answers in prose; this section's errors are codes the UI translates. */
function authFailureCode(error: string): string {
  return error === NOT_FOUND_ERROR ? ACCESS_ERROR.notFound : ACCESS_ERROR.forbidden;
}

async function lockProject(tx: PrismaTx, projectId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
}

/** True when `userId` is the project's only maintainer -- i.e. losing it would leave none. */
async function isLastMaintainer(tx: PrismaTx, projectId: string, userId: string): Promise<boolean> {
  const maintainers = await tx.projectMemberGrant.findMany({ where: { projectId, roles: { has: 'maintainer' } }, select: { userId: true } });
  return maintainers.length === 1 && maintainers[0].userId === userId;
}

export const setProjectMemberRoles = withUsage('setProjectMemberRoles', async (projectId: string, userId: string, roles: string[]): Promise<ActionResult<ProjectMemberRow>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: authFailureCode(auth.error) };

  const normalized = normalizeGrantRoles(roles);
  if (!normalized) return { success: false, error: ACCESS_ERROR.unknownRole };
  const target = await prisma.user.findFirst({ where: { id: userId, deactivatedAt: null }, select: { id: true, name: true, githubLogin: true } });
  if (!target) return { success: false, error: ACCESS_ERROR.unknownUser };

  const refused = await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    if (!(await lockActiveUser(tx, userId))) return ACCESS_ERROR.unknownUser;
    if (!normalized.includes('maintainer') && auth.user.role !== 'admin' && (await isLastMaintainer(tx, projectId, userId))) {
      return ACCESS_ERROR.lastMaintainer;
    }
    await tx.projectMemberGrant.upsert({
      where: { projectId_userId: { projectId, userId } },
      create: { projectId, userId, roles: normalized },
      update: { roles: normalized },
    });
    return null;
  });
  if (refused) return { success: false, error: refused };

  revalidatePath('/', 'layout');
  return { success: true, data: { userId: target.id, name: target.name, githubLogin: target.githubLogin, roles: normalized } };
});

export const removeProjectMember = withUsage('removeProjectMember', async (projectId: string, userId: string): Promise<ActionResult<{ userId: string }>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: authFailureCode(auth.error) };

  const refused = await prisma.$transaction(async (tx) => {
    await lockProject(tx, projectId);
    if (auth.user.role !== 'admin' && (await isLastMaintainer(tx, projectId, userId))) return ACCESS_ERROR.lastMaintainer;
    await tx.projectMemberGrant.deleteMany({ where: { projectId, userId } });
    return null;
  });
  if (refused) return { success: false, error: refused };

  revalidatePath('/', 'layout');
  return { success: true, data: { userId } };
});

export interface ProjectTeamRow {
  teamId: string;
  name: string;
  roles: TeamGrantableRole[];
}

// No project lock here: a team grant never carries maintainer, so it cannot affect the
// last-maintainer rule the member actions above serialize on.
export const setProjectTeamRoles = withUsage('setProjectTeamRoles', async (projectId: string, teamId: string, roles: string[]): Promise<ActionResult<ProjectTeamRow>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: authFailureCode(auth.error) };
  const normalized = normalizeTeamGrantRoles(roles);
  if (!normalized) return { success: false, error: ACCESS_ERROR.unknownRole };
  const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true, name: true } });
  if (!team) return { success: false, error: ACCESS_ERROR.unknownTeam };
  await prisma.projectTeamGrant.upsert({
    where: { projectId_teamId: { projectId, teamId } },
    create: { projectId, teamId, roles: normalized },
    update: { roles: normalized },
  });
  revalidatePath('/', 'layout');
  return { success: true, data: { teamId: team.id, name: team.name, roles: normalized } };
});

export const removeProjectTeam = withUsage('removeProjectTeam', async (projectId: string, teamId: string): Promise<ActionResult<{ teamId: string }>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: authFailureCode(auth.error) };
  await prisma.projectTeamGrant.deleteMany({ where: { projectId, teamId } });
  revalidatePath('/', 'layout');
  return { success: true, data: { teamId } };
});
