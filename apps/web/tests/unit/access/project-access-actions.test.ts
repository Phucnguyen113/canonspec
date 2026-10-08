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
const { removeProjectMember, setProjectMemberRoles } = await import('@/lib/actions/project-access');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

async function setup() {
  const project = await f.createTestProject({ grantExisting: false });
  const maintainer = await f.createTestUser({ name: 'M', grantExisting: false });
  await f.grantProject(maintainer.id, project.id, ['maintainer']);
  const other = await f.createTestUser({ name: 'O', grantExisting: false });
  sessionRef.current = f.actorFor(maintainer);
  return { project, maintainer, other };
}
const rolesOf = async (projectId: string, userId: string) =>
  (await prisma.projectMemberGrant.findUnique({ where: { projectId_userId: { projectId, userId } } }))?.roles ?? null;

describe('project access management', () => {
  beforeEach(resetUnitTestDb);

  it('a maintainer adds a person, changes their roles and removes them', async () => {
    const { project, other } = await setup();
    const added = await setProjectMemberRoles(project.id, other.id, ['reviewer', 'viewer']);
    expect(added).toEqual({ success: true, data: { userId: other.id, name: 'O', githubLogin: null, roles: ['reviewer'] } });
    await setProjectMemberRoles(project.id, other.id, []);
    expect(await rolesOf(project.id, other.id)).toEqual([]); // viewer only
    expect(await removeProjectMember(project.id, other.id)).toEqual({ success: true, data: { userId: other.id } });
    expect(await rolesOf(project.id, other.id)).toBeNull();
  });

  it('an editor (not maintainer) is forbidden; an outsider gets not-found', async () => {
    const { project, other } = await setup();
    const editor = await f.createTestUser({ grantExisting: false });
    await f.grantProject(editor.id, project.id, ['editor']);
    sessionRef.current = f.actorFor(editor);
    expect(await setProjectMemberRoles(project.id, other.id, ['editor'])).toEqual({ success: false, error: ACCESS_ERROR.forbidden });
    sessionRef.current = f.actorFor(other);
    expect(await setProjectMemberRoles(project.id, other.id, ['maintainer'])).toEqual({ success: false, error: ACCESS_ERROR.notFound });
  });

  it('refuses removing the last maintainer, by untick or by removal', async () => {
    const { project, maintainer } = await setup();
    expect(await setProjectMemberRoles(project.id, maintainer.id, ['editor'])).toEqual({ success: false, error: ACCESS_ERROR.lastMaintainer });
    expect(await removeProjectMember(project.id, maintainer.id)).toEqual({ success: false, error: ACCESS_ERROR.lastMaintainer });
    expect(await rolesOf(project.id, maintainer.id)).toEqual(['maintainer']);
  });

  it('allows stepping down once someone else is a maintainer', async () => {
    const { project, maintainer, other } = await setup();
    await setProjectMemberRoles(project.id, other.id, ['maintainer']);
    expect((await setProjectMemberRoles(project.id, maintainer.id, ['editor'])).success).toBe(true);
  });

  it('two maintainers demoting each other at once cannot both succeed', async () => {
    const { project, maintainer, other } = await setup();
    await setProjectMemberRoles(project.id, other.id, ['maintainer']);
    // Both calls share sessionRef, so each demotes the OTHER person as the maintainer acting.
    const results = await Promise.all([
      setProjectMemberRoles(project.id, other.id, []),
      setProjectMemberRoles(project.id, maintainer.id, []),
    ]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    const maintainers = await prisma.projectMemberGrant.count({ where: { projectId: project.id, roles: { has: 'maintainer' } } });
    expect(maintainers).toBe(1);
  });

  it('an admin may remove the last maintainer (admins can always repair access)', async () => {
    const { project, maintainer } = await setup();
    sessionRef.current = f.actorFor(await f.createTestUser({ role: 'admin' }));
    expect((await removeProjectMember(project.id, maintainer.id)).success).toBe(true);
  });

  it('rejects an unknown role and an unknown user', async () => {
    const { project, other } = await setup();
    expect(await setProjectMemberRoles(project.id, other.id, ['owner'])).toEqual({ success: false, error: ACCESS_ERROR.unknownRole });
    expect(await setProjectMemberRoles(project.id, 'nobody', ['editor'])).toEqual({ success: false, error: ACCESS_ERROR.unknownUser });
  });
});
