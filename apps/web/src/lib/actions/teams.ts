'use server';

// Team management (2026-10-02-organization-teams-design, phase 2). Admins own the team list and
// who leads; a lead manages the plain members of their own team. Every action authorizes first
// (lib/team-access.ts) -- createTeam is org-level and admin-only, so it uses requireRole.
import { revalidatePath } from 'next/cache';
import { Prisma } from '@/generated/prisma/client';
import { requireRole } from '@/lib/auth-guard';
import { lockActiveUser } from '@/lib/org-users-core';
import { prisma } from '@/lib/prisma';
import type { ActionResult } from '@/lib/spec-write/action-result';
import { tryAuthorizeTeam } from '@/lib/team-access';
import { TEAM_ERROR } from '@/lib/team-errors';
import { withUsage } from '@/lib/usage/with-usage';

export interface TeamMemberRow {
  userId: string;
  name: string | null;
  githubLogin: string | null;
  isLead: boolean;
}

const NAME_MAX = 100;

function cleanName(name: string): string | null {
  const trimmed = name.trim();
  return trimmed && trimmed.length <= NAME_MAX ? trimmed : null;
}

const isUniqueViolation = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

export const createTeam = withUsage('createTeam', async (name: string): Promise<ActionResult<{ id: string; name: string }>> => {
  await requireRole(['admin']);
  const clean = cleanName(name);
  if (!clean) return { success: false, error: TEAM_ERROR.nameRequired };
  try {
    const team = await prisma.team.create({ data: { name: clean }, select: { id: true, name: true } });
    revalidatePath('/', 'layout');
    return { success: true, data: team };
  } catch (err) {
    if (isUniqueViolation(err)) return { success: false, error: TEAM_ERROR.nameTaken };
    throw err;
  }
});

export const renameTeam = withUsage('renameTeam', async (teamId: string, name: string): Promise<ActionResult<{ id: string; name: string }>> => {
  const auth = await tryAuthorizeTeam(teamId, 'admin');
  if (!auth.ok) return { success: false, error: auth.error };
  const clean = cleanName(name);
  if (!clean) return { success: false, error: TEAM_ERROR.nameRequired };
  try {
    const team = await prisma.team.update({ where: { id: teamId }, data: { name: clean }, select: { id: true, name: true } });
    revalidatePath('/', 'layout');
    return { success: true, data: team };
  } catch (err) {
    if (isUniqueViolation(err)) return { success: false, error: TEAM_ERROR.nameTaken };
    throw err;
  }
});

// Cascades memberships and project grants (schema onDelete). Members keep their direct grants.
export const deleteTeam = withUsage('deleteTeam', async (teamId: string): Promise<ActionResult<{ id: string }>> => {
  const auth = await tryAuthorizeTeam(teamId, 'admin');
  if (!auth.ok) return { success: false, error: auth.error };
  await prisma.team.delete({ where: { id: teamId } });
  revalidatePath('/', 'layout');
  return { success: true, data: { id: teamId } };
});

async function memberRow(teamId: string, userId: string): Promise<TeamMemberRow> {
  const m = await prisma.teamMember.findUniqueOrThrow({
    where: { teamId_userId: { teamId, userId } },
    select: { isLead: true, user: { select: { id: true, name: true, githubLogin: true } } },
  });
  return { userId: m.user.id, name: m.user.name, githubLogin: m.user.githubLogin, isLead: m.isLead };
}

// Admin only. Making a non-member a lead adds them to the team.
export const setTeamLead = withUsage('setTeamLead', async (teamId: string, userId: string, isLead: boolean): Promise<ActionResult<TeamMemberRow>> => {
  const auth = await tryAuthorizeTeam(teamId, 'admin');
  if (!auth.ok) return { success: false, error: auth.error };
  const ok = await prisma.$transaction(async (tx) => {
    // Active only, under a share lock: a concurrent deactivation waits and then removes this row.
    if (!(await lockActiveUser(tx, userId))) return false;
    await tx.teamMember.upsert({
      where: { teamId_userId: { teamId, userId } },
      create: { teamId, userId, isLead },
      update: { isLead },
    });
    return true;
  });
  if (!ok) return { success: false, error: TEAM_ERROR.unknownUser };
  revalidatePath('/', 'layout');
  return { success: true, data: await memberRow(teamId, userId) };
});

export const addTeamMember = withUsage('addTeamMember', async (teamId: string, userId: string): Promise<ActionResult<TeamMemberRow>> => {
  const auth = await tryAuthorizeTeam(teamId, 'lead');
  if (!auth.ok) return { success: false, error: auth.error };
  // An existing membership (lead or not) is left as is: adding never demotes.
  const ok = await prisma.$transaction(async (tx) => {
    // Active only, under a share lock: a concurrent deactivation waits and then removes this row.
    if (!(await lockActiveUser(tx, userId))) return false;
    await tx.teamMember.upsert({ where: { teamId_userId: { teamId, userId } }, create: { teamId, userId }, update: {} });
    return true;
  });
  if (!ok) return { success: false, error: TEAM_ERROR.unknownUser };
  revalidatePath('/', 'layout');
  return { success: true, data: await memberRow(teamId, userId) };
});

export const removeTeamMember = withUsage('removeTeamMember', async (teamId: string, userId: string): Promise<ActionResult<{ userId: string }>> => {
  const auth = await tryAuthorizeTeam(teamId, 'lead');
  if (!auth.ok) return { success: false, error: auth.error };
  // A non-admin never deletes a lead: the isLead filter lives in the delete itself, so a member
  // promoted between a pre-check and the delete cannot be removed by a lead.
  const { count } = await prisma.teamMember.deleteMany({ where: auth.team.isAdmin ? { teamId, userId } : { teamId, userId, isLead: false } });
  if (count === 0 && (await prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } }, select: { userId: true } }))) {
    return { success: false, error: TEAM_ERROR.leadRemoval };
  }
  revalidatePath('/', 'layout');
  return { success: true, data: { userId } };
});
