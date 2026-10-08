import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requirePageSession: async () => {
    if (!sessionRef.current) throw new Error('NEXT_REDIRECT /signin');
    return sessionRef.current;
  },
}));

const { requireProjectPage } = await import('@/lib/project-access');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

describe('requireProjectPage', () => {
  beforeEach(resetUnitTestDb);

  it('a user with no grant gets notFound, exactly like a nonexistent project', async () => {
    const project = await f.createTestProject({ grantExisting: false });
    sessionRef.current = f.actorFor(await f.createTestUser({ grantExisting: false }));
    await expect(requireProjectPage(project.id)).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(requireProjectPage('no-such-project')).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('a viewer gets in with exactly the viewer role', async () => {
    const project = await f.createTestProject({ grantExisting: false });
    const user = await f.createTestUser({ grantExisting: false });
    await f.grantProject(user.id, project.id, []);
    sessionRef.current = f.actorFor(user);
    const { access } = await requireProjectPage(project.id);
    expect([...access.roles]).toEqual(['viewer']);
  });

  it('signed out still goes to sign-in, not 404', async () => {
    sessionRef.current = null;
    await expect(requireProjectPage('any')).rejects.toThrow('NEXT_REDIRECT /signin');
  });
});
