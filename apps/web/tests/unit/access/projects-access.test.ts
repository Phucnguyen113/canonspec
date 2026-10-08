import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/i18n/navigation', () => ({ redirect: () => { throw new Error('NEXT_REDIRECT'); } }));
vi.mock('@/lib/auth-guard', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/auth-guard')>();
  const current = async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  };
  return {
    ...original,
    requireSession: current,
    getOptionalSession: async () => sessionRef.current,
    requireRole: async (allowed: string[]) => {
      const user = await current();
      if (user.role !== 'admin' && !allowed.includes(user.role)) throw new original.ForbiddenError();
      return user;
    },
  };
});

const { createProject } = await import('@/lib/actions/projects');
const { createScreen } = await import('@/lib/actions/screens');
const access = await import('@/lib/project-access');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

describe('project creation and screens under per-project access', () => {
  beforeEach(resetUnitTestDb);

  it('the creator can see and maintain a new project', async () => {
    const user = await f.createTestUser({ role: 'member', grantExisting: false });
    await f.createTestTeam({ leadIds: [user.id] });
    sessionRef.current = f.actorFor(user);
    await createProject(form({ name: 'Fresh' }));
    const project = await prisma.project.findFirstOrThrow({ where: { name: 'Fresh' } });
    expect(await access.accessibleProjectIds(f.actorFor(user))).toEqual([project.id]);
    const roles = (await access.authorizeFor(f.actorFor(user), { projectId: project.id }, ['maintainer'])).roles;
    expect([...roles].sort()).toEqual(['editor', 'maintainer', 'viewer']);
  });

  it('a plain member cannot create a project', async () => {
    sessionRef.current = f.actorFor(await f.createTestUser({ role: 'member', grantExisting: false }));
    await expect(createProject(form({ name: 'Nope' }))).rejects.toThrow(/Only admins and team leads/);
    expect(await prisma.project.count()).toBe(0);
  });

  it('createScreen in an ungranted project is refused before anything is written', async () => {
    const project = await f.createTestProject({ grantExisting: false });
    sessionRef.current = f.actorFor(await f.createTestUser({ grantExisting: false }));
    await expect(createScreen(project.id, 'en', form({ screenId: 'S1', name: 'S' }))).rejects.toBeInstanceOf(access.ProjectNotFoundError);
    expect(await prisma.screen.count()).toBe(0);
  });
});
