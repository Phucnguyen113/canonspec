// Node-safe project access lookup, shared by project-access.ts (which adds React's per-request
// cache) and the realtime WebSocket process (run by tsx, outside Next).
//
// No '@/' imports, no 'server-only', no 'react', no 'next/*': relative imports only, like
// spec-write/fill-rule-numbers.ts. The client is structural (the two reads it makes), so the
// app's extended client, a plain PrismaClient and a transaction client all fit.
import { resolveProjectRoles, type ProjectRole } from '@screen-spec/shared';

export interface ProjectAccess {
  projectId: string;
  roles: ReadonlySet<ProjectRole>;
}

export interface ProjectAccessDb {
  projectMemberGrant: {
    findUnique(args: {
      where: { projectId_userId: { projectId: string; userId: string } };
      select: { roles: true };
    }): PromiseLike<{ roles: string[] } | null>;
  };
  projectTeamGrant: {
    findMany(args: {
      where: { projectId: string; team: { members: { some: { userId: string } } } };
      select: { roles: true };
    }): PromiseLike<{ roles: string[] }[]>;
  };
}

export async function loadProjectAccessFor(
  db: ProjectAccessDb,
  userId: string,
  globalRole: string,
  projectId: string,
): Promise<ProjectAccess | null> {
  if (globalRole === 'admin') {
    const roles = resolveProjectRoles({ globalRole, directGrant: null });
    return roles ? { projectId, roles } : null;
  }
  // Direct grant + the grants of every team the user is in, in two indexed reads.
  const [direct, teamGrants] = await Promise.all([
    db.projectMemberGrant.findUnique({ where: { projectId_userId: { projectId, userId } }, select: { roles: true } }),
    db.projectTeamGrant.findMany({ where: { projectId, team: { members: { some: { userId } } } }, select: { roles: true } }),
  ]);
  const roles = resolveProjectRoles({ globalRole, directGrant: direct?.roles ?? null, teamGrants: teamGrants.map((g) => g.roles) });
  return roles ? { projectId, roles } : null;
}
