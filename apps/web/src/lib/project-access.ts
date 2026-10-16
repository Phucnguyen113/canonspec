// Per-project access (2026-10-02-organization-teams-design, phase 1). The one door every
// project-scoped entry point goes through, as its FIRST statement -- before any other read, so
// an ungranted caller learns nothing, not even through an error message built from a pre-read.
//
// No access answers "not found", never "forbidden": the caller must not be able to tell an id
// that does not exist from one they may not see. Forbidden is only for "you can see this
// project but your roles on it do not cover this".
import 'server-only';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { hasProjectRole, resolveProjectRoles, type ProjectRole } from '@screen-spec/shared';
import { ForbiddenError, requirePageSession, requireSession, type SessionUser } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { BusinessError, NOT_FOUND_ERROR } from '@/lib/spec-write/errors';

// A BusinessError so that an action whose catch runs classifySpecWriteError (confirmAnchor, the
// bulk board actions, deleteDesign, …) reports it as the not-found text, not as 'unexpected'.
export class ProjectNotFoundError extends BusinessError {
  constructor() {
    super(NOT_FOUND_ERROR);
    this.name = 'ProjectNotFoundError';
  }
}

const TARGET_KEYS = ['projectId', 'screenId', 'designId', 'nodeId', 'sectionId', 'sharedSpecId', 'commentId', 'flowId', 'acId'] as const;
type TargetKey = (typeof TARGET_KEYS)[number];

// Exactly one id per target: every other key is `never`, so `{ projectId, nodeId }` does not type-check.
type Only<K extends TargetKey> = { [P in K]: string } & { [P in Exclude<TargetKey, K>]?: never };

export type AccessTarget = { [K in TargetKey]: Only<K> }[TargetKey];

export interface ProjectAccess {
  projectId: string;
  roles: ReadonlySet<ProjectRole>;
}

const viaScreen = { select: { screen: { select: { projectId: true } } } } as const;

/** The project an id belongs to, or null when the id does not exist. One indexed read. */
export async function projectIdOf(target: AccessTarget): Promise<string | null> {
  // Runtime twin of the type: a client-supplied object with two ids must not pick one silently
  // (confused deputy). Fail closed with the same answer as an unknown id.
  const present = TARGET_KEYS.filter((key) => (target as Record<string, unknown>)[key] !== undefined);
  if (present.length !== 1 || typeof (target as Record<string, unknown>)[present[0]] !== 'string') {
    throw new ProjectNotFoundError();
  }
  if ('projectId' in target) {
    return (await prisma.project.findUnique({ where: { id: target.projectId }, select: { id: true } }))?.id ?? null;
  }
  if ('screenId' in target) {
    return (await prisma.screen.findUnique({ where: { id: target.screenId }, select: { projectId: true } }))?.projectId ?? null;
  }
  if ('designId' in target) {
    return (await prisma.design.findUnique({ where: { id: target.designId }, ...viaScreen }))?.screen.projectId ?? null;
  }
  if ('nodeId' in target) {
    return (await prisma.node.findUnique({ where: { id: target.nodeId }, ...viaScreen }))?.screen.projectId ?? null;
  }
  if ('sectionId' in target) {
    return (await prisma.section.findUnique({ where: { id: target.sectionId }, ...viaScreen }))?.screen.projectId ?? null;
  }
  if ('sharedSpecId' in target) {
    return (await prisma.sharedSpec.findUnique({ where: { id: target.sharedSpecId }, select: { projectId: true } }))?.projectId ?? null;
  }
  if ('flowId' in target) {
    return (await prisma.flow.findUnique({ where: { id: target.flowId }, select: { projectId: true } }))?.projectId ?? null;
  }
  if ('acId' in target) {
    return (await prisma.acceptanceCriterion.findUnique({ where: { id: target.acId }, ...viaScreen }))?.screen.projectId ?? null;
  }
  const comment = await prisma.nodeComment.findUnique({
    where: { id: target.commentId },
    select: { node: { select: { screen: { select: { projectId: true } } } } },
  });
  return comment?.node.screen.projectId ?? null;
}

// Keyed on primitives so React's per-request cache() actually hits: a page and the actions it
// renders, or a withUsage wrapper and its body, ask for the same pair more than once.
const loadProjectAccess = cache(async (userId: string, globalRole: string, projectId: string): Promise<ProjectAccess | null> => {
  if (globalRole === 'admin') {
    const roles = resolveProjectRoles({ globalRole, directGrant: null });
    return roles ? { projectId, roles } : null;
  }
  // Direct grant + the grants of every team the user is in, in two indexed reads.
  const [direct, teamGrants] = await Promise.all([
    prisma.projectMemberGrant.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { roles: true } }),
    prisma.projectTeamGrant.findMany({ where: { projectId, team: { members: { some: { userId } } } }, select: { roles: true } }),
  ]);
  const roles = resolveProjectRoles({ globalRole, directGrant: direct?.roles ?? null, teamGrants: teamGrants.map((g) => g.roles) });
  return roles ? { projectId, roles } : null;
});

/** The user's roles on a project they are known to reach, or null. Does NOT check the project
 * exists -- for admin it answers every role for any string. Go through authorizeFor when the id
 * came from a caller. */
export function getProjectAccess(user: SessionUser, projectId: string): Promise<ProjectAccess | null> {
  return loadProjectAccess(user.id, user.role, projectId);
}

/** For callers that already hold the actor (MCP, plugin routes, cores). */
export async function authorizeFor(user: SessionUser, target: AccessTarget, need: readonly ProjectRole[] = []): Promise<ProjectAccess> {
  const projectId = await projectIdOf(target);
  const access = projectId ? await getProjectAccess(user, projectId) : null;
  if (!access) throw new ProjectNotFoundError();
  if (!hasProjectRole(access.roles, need)) throw new ForbiddenError();
  return access;
}

/** For Server Actions that throw on failure (the ones that used requireRole/requireSession). */
export async function authorize(target: AccessTarget, need: readonly ProjectRole[] = []): Promise<{ user: SessionUser; access: ProjectAccess }> {
  const user = await requireSession();
  return { user, access: await authorizeFor(user, target, need) };
}

export type Authorized = { ok: true; user: SessionUser; access: ProjectAccess } | { ok: false; error: string };

/** For Server Actions that return ActionResult: not-found / forbidden come back as the same
 * `{ success: false, error }` text a core would have produced. No session still throws. */
export async function tryAuthorize(target: AccessTarget, need: readonly ProjectRole[] = []): Promise<Authorized> {
  try {
    const { user, access } = await authorize(target, need);
    return { ok: true, user, access };
  } catch (error) {
    if (error instanceof ProjectNotFoundError) return { ok: false, error: NOT_FOUND_ERROR };
    if (error instanceof ForbiddenError) return { ok: false, error: error.message };
    throw error;
  }
}

/** Projects a list surface may show, through a direct grant or any team the user is in. `need`
 * filters by role (the plugin lists only projects it can sync into). Admin gets 'all' so callers
 * skip the filter rather than enumerate. */
export async function accessibleProjectIds(user: SessionUser, need: readonly ProjectRole[] = []): Promise<'all' | string[]> {
  if (user.role === 'admin') return 'all';
  const [direct, viaTeams] = await Promise.all([
    prisma.projectMemberGrant.findMany({ where: { userId: user.id }, select: { projectId: true, roles: true } }),
    prisma.projectTeamGrant.findMany({ where: { team: { members: { some: { userId: user.id } } } }, select: { projectId: true, roles: true } }),
  ]);
  const byProject = new Map<string, { direct: string[] | null; teams: string[][] }>();
  for (const g of direct) byProject.set(g.projectId, { direct: g.roles, teams: [] });
  for (const g of viaTeams) {
    const entry = byProject.get(g.projectId) ?? { direct: null, teams: [] };
    entry.teams.push(g.roles);
    byProject.set(g.projectId, entry);
  }
  return [...byProject.entries()]
    .filter(([, e]) => {
      const roles = resolveProjectRoles({ globalRole: user.role, directGrant: e.direct, teamGrants: e.teams });
      return roles != null && hasProjectRole(roles, need);
    })
    .map(([projectId]) => projectId);
}

export function projectWhere(ids: 'all' | string[]): { id?: { in: string[] } } {
  return ids === 'all' ? {} : { id: { in: ids } };
}

/** For pages under /projects/[projectId]: signed-out -> sign-in, no access -> 404. */
export async function requireProjectPage(projectId: string): Promise<{ user: SessionUser; access: ProjectAccess }> {
  const user = await requirePageSession();
  try {
    return { user, access: await authorizeFor(user, { projectId }) };
  } catch (error) {
    if (error instanceof ProjectNotFoundError) notFound();
    throw error;
  }
}
