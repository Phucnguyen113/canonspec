import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  },
  getOptionalSession: async () => sessionRef.current,
}));

const { ACCESS_ERROR } = await import('@/lib/project-access-errors');
const { removeProjectTeam, setProjectTeamRoles } = await import('@/lib/actions/project-access');
const { loadEffectiveAccess } = await import('@/lib/effective-access');
const { PROJECT_ROLES } = await import('@screen-spec/shared');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

async function setup() {
  const project = await f.createTestProject({ grantExisting: false });
  const maintainer = await f.createTestUser({ role: 'member', name: 'M', grantExisting: false });
  await f.grantProject(maintainer.id, project.id, ['maintainer']);
  const member = await f.createTestUser({ role: 'member', name: 'T', grantExisting: false });
  const team = await f.createTestTeam({ name: 'Design', memberIds: [member.id] });
  sessionRef.current = f.actorFor(maintainer);
  return { project, maintainer, member, team };
}

describe('team grants on a project', () => {
  beforeEach(resetUnitTestDb);

  it('a maintainer grants a team, changes its roles and removes it', async () => {
    const { project, team } = await setup();
    expect(await setProjectTeamRoles(project.id, team.id, ['reviewer', 'viewer'])).toEqual({ success: true, data: { teamId: team.id, name: 'Design', roles: ['reviewer'] } });
    await setProjectTeamRoles(project.id, team.id, []);
    expect((await prisma.projectTeamGrant.findUniqueOrThrow({ where: { projectId_teamId: { projectId: project.id, teamId: team.id } } })).roles).toEqual([]);
    expect(await removeProjectTeam(project.id, team.id)).toEqual({ success: true, data: { teamId: team.id } });
    expect(await prisma.projectTeamGrant.count()).toBe(0);
  });

  it('refuses maintainer for a team, an unknown team, and a non-maintainer caller', async () => {
    const { project, team, member } = await setup();
    expect(await setProjectTeamRoles(project.id, team.id, ['maintainer'])).toEqual({ success: false, error: ACCESS_ERROR.unknownRole });
    expect(await setProjectTeamRoles(project.id, 'nope', ['editor'])).toEqual({ success: false, error: ACCESS_ERROR.unknownTeam });
    await f.grantProject(member.id, project.id, ['editor']);
    sessionRef.current = f.actorFor(member);
    expect(await setProjectTeamRoles(project.id, team.id, ['editor'])).toEqual({ success: false, error: ACCESS_ERROR.forbidden });
  });

  it('effective access lists each person once with every source of their roles', async () => {
    const { project, maintainer, member, team } = await setup();
    await setProjectTeamRoles(project.id, team.id, ['reviewer']);
    await f.grantProject(member.id, project.id, ['editor']);
    const rows = await loadEffectiveAccess(project.id);
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName.M.roles).toEqual(['viewer', 'maintainer']);
    expect(byName.T.roles).toEqual(['viewer', 'editor', 'reviewer']);
    expect(byName.T.sources).toEqual([
      { kind: 'direct', roles: ['editor'] },
      { kind: 'team', teamName: 'Design', roles: ['reviewer'] },
    ]);
    expect(rows.find((r) => r.userId === maintainer.id)?.sources).toEqual([{ kind: 'direct', roles: ['maintainer'] }]);
  });

  it('names admin as a source, and shows only team-grantable roles for a team source', async () => {
    const { project, member, team } = await setup();
    const admin = await f.createTestUser({ role: 'admin', name: 'A', grantExisting: false });
    await f.grantProject(admin.id, project.id, ['editor']);
    // A tampered stored grant: the resolver ignores maintainer, and so must the display.
    await prisma.projectTeamGrant.create({ data: { projectId: project.id, teamId: team.id, roles: ['maintainer'] } });
    const rows = await loadEffectiveAccess(project.id);
    expect(rows.find((r) => r.userId === admin.id)?.sources).toEqual([
      { kind: 'admin', roles: [...PROJECT_ROLES] },
      { kind: 'direct', roles: ['editor'] },
    ]);
    expect(rows.find((r) => r.userId === member.id)?.sources).toEqual([{ kind: 'team', teamName: 'Design', roles: [] }]);
  });
});
