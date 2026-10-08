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

const { NOT_FOUND_ERROR } = await import('@/lib/spec-write/errors');
const flows = await import('@/lib/actions/flows');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

async function userWith(projectId: string, roles: string[] | null, globalRole = 'editor') {
  const user = await f.createTestUser({ role: globalRole, grantExisting: false });
  if (roles) await f.grantProject(user.id, projectId, roles);
  sessionRef.current = f.actorFor(user);
  return user;
}

describe('flow actions under project access', () => {
  beforeEach(resetUnitTestDb);

  it('a viewer cannot create a flow; an ungranted user sees not-found on update', async () => {
    const project = await f.createTestProject({ grantExisting: false });
    await userWith(project.id, []);
    expect((await flows.createFlow(project.id, f.loc('x'))).success).toBe(false);

    const flow = await f.createTestFlow(project.id);
    await userWith(project.id, null);
    expect(await flows.updateFlow(flow.id, { name: f.loc('y') })).toEqual({ success: false, error: NOT_FOUND_ERROR });
  });

  it('an editor can create a flow and gets FL-01', async () => {
    const project = await f.createTestProject({ grantExisting: false });
    await userWith(project.id, ['editor']);
    expect(await flows.createFlow(project.id, f.loc('Order'))).toMatchObject({ success: true, data: { code: 'FL-01' } });
  });
});
