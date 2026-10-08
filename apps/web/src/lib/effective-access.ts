// Who can reach a project and why (2026-10-02-organization-teams-design, phase 2): one row per
// person holding a direct grant or belonging to a granted team, with every source of their roles.
// Read-only, for the Access section. Admins reach every project without a grant and are only
// listed when they also hold one.
import 'server-only';
import { PROJECT_ROLES, TEAM_GRANTABLE_ROLES, resolveProjectRoles, type ProjectRole } from '@screen-spec/shared';
import { prisma } from '@/lib/prisma';

export interface EffectiveAccessRow {
  userId: string;
  name: string | null;
  githubLogin: string | null;
  roles: ProjectRole[];
  sources: { kind: 'admin' | 'direct' | 'team'; teamName?: string; roles: string[] }[];
}

export async function loadEffectiveAccess(projectId: string): Promise<EffectiveAccessRow[]> {
  const userSelect = { id: true, name: true, githubLogin: true, role: true } as const;
  const [direct, teams] = await Promise.all([
    prisma.projectMemberGrant.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' }, select: { roles: true, user: { select: userSelect } } }),
    prisma.projectTeamGrant.findMany({
      where: { projectId },
      orderBy: { createdAt: 'asc' },
      select: { roles: true, team: { select: { name: true, members: { select: { user: { select: userSelect } } } } } },
    }),
  ]);

  type Acc = { user: { id: string; name: string | null; githubLogin: string | null; role: string }; direct: string[] | null; teams: { name: string; roles: string[] }[] };
  const byUser = new Map<string, Acc>();
  const entry = (user: Acc['user']) => byUser.get(user.id) ?? byUser.set(user.id, { user, direct: null, teams: [] }).get(user.id)!;
  for (const g of direct) entry(g.user).direct = g.roles;
  for (const g of teams) for (const m of g.team.members) entry(m.user).teams.push({ name: g.team.name, roles: g.roles });

  return [...byUser.values()].map(({ user, direct: d, teams: t }) => {
    const resolved = resolveProjectRoles({ globalRole: user.role, directGrant: d, teamGrants: t.map((x) => x.roles) }) ?? new Set<ProjectRole>();
    return {
      userId: user.id,
      name: user.name,
      githubLogin: user.githubLogin,
      // Stable display order, regardless of grant order.
      roles: PROJECT_ROLES.filter((r) => resolved.has(r)),
      sources: [
        ...(user.role === 'admin' ? [{ kind: 'admin' as const, roles: [...PROJECT_ROLES] as string[] }] : []),
        ...(d ? [{ kind: 'direct' as const, roles: d }] : []), ...t.map((x) => ({ kind: 'team' as const, teamName: x.name, roles: x.roles.filter((r) => (TEAM_GRANTABLE_ROLES as readonly string[]).includes(r)) })),
      ],
    };
  });
}
