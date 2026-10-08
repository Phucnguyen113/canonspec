import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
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

const admin = await import('@/lib/actions/admin-users');
const teams = await import('@/lib/actions/teams');
const access = await import('@/lib/actions/project-access');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

const as = (user: { id: string; role: string }) => {
  sessionRef.current = { id: user.id, role: user.role, githubLogin: null };
};

describe('org membership actions', () => {
  beforeEach(resetUnitTestDb);

  it('only an admin adds users; logins are validated and unique whatever the case', async () => {
    const boss = await f.createTestUser({ role: 'admin', grantExisting: false });
    const member = await f.createTestUser({ role: 'member', grantExisting: false });
    as(member);
    await expect(admin.addOrgUser('alice')).rejects.toThrow(/Forbidden/);
    as(boss);
    const added = await admin.addOrgUser(' @Alice ');
    expect(added).toEqual({ success: true, data: expect.objectContaining({ githubLogin: 'Alice', role: 'member', deactivated: false, hasSignedIn: false, teams: [] }) });
    expect(await admin.addOrgUser('ALICE')).toEqual({ success: false, error: 'already-exists' });
    expect(await admin.addOrgUser('not a login')).toEqual({ success: false, error: 'invalid-login' });
    // A deactivated row is still that person: point the admin at Reactivate, never a second row.
    if (!added.success) throw new Error('unreachable');
    await prisma.user.update({ where: { id: added.data.id }, data: { deactivatedAt: new Date() } });
    expect(await admin.addOrgUser('alice')).toEqual({ success: false, error: 'exists-deactivated' });
    expect(await prisma.user.count({ where: { githubLogin: { equals: 'alice', mode: 'insensitive' } } })).toBe(1);
  });

  it('deactivate refuses yourself and the last admin, then reactivates', async () => {
    const boss = await f.createTestUser({ role: 'admin', grantExisting: false });
    const user = await f.createTestUser({ role: 'member', githubLogin: 'bob', grantExisting: false });
    as(boss);
    expect(await admin.deactivateUser(boss.id)).toEqual({ success: false, error: 'self' });
    expect(await admin.deactivateUser('nope')).toEqual({ success: false, error: 'not-found' });
    const off = await admin.deactivateUser(user.id);
    expect(off).toEqual({ success: true, data: expect.objectContaining({ id: user.id, deactivated: true }) });
    expect(await admin.updateUserRole(user.id, 'admin')).toEqual({ success: false, error: 'deactivated' });
    const on = await admin.reactivateUser(user.id);
    expect(on).toEqual({ success: true, data: expect.objectContaining({ id: user.id, deactivated: false }) });
  });

  it('updateUserRole answers codes', async () => {
    const boss = await f.createTestUser({ role: 'admin', grantExisting: false });
    as(boss);
    expect(await admin.updateUserRole(boss.id, 'member')).toEqual({ success: false, error: 'last-admin' });
    expect(await admin.updateUserRole(boss.id, 'owner')).toEqual({ success: false, error: 'invalid-role' });
  });

  it('the dev fallback admin row never counts as another admin for the last-admin guards', async () => {
    const { DEV_FALLBACK_USER_ID } = await import('@/lib/auth-guard');
    const boss = await f.createTestUser({ role: 'admin', grantExisting: false });
    await prisma.user.create({ data: { id: DEV_FALLBACK_USER_ID, name: 'Dev (no login yet)', role: 'admin' } });
    as(boss);
    expect(await admin.updateUserRole(boss.id, 'member')).toEqual({ success: false, error: 'last-admin' });
    as({ id: DEV_FALLBACK_USER_ID, role: 'admin' });
    expect(await admin.deactivateUser(boss.id)).toEqual({ success: false, error: 'last-admin' });
    expect(await prisma.user.findUniqueOrThrow({ where: { id: boss.id } })).toMatchObject({ role: 'admin', deactivatedAt: null });
  });

  it('a deactivated user cannot be added to a team, made lead, or granted a project', async () => {
    const boss = await f.createTestUser({ role: 'admin', grantExisting: false });
    const gone = await f.createTestUser({ role: 'member', grantExisting: false });
    const project = await f.createTestProject({ grantExisting: false });
    const team = await f.createTestTeam({ name: 'T' });
    await prisma.user.update({ where: { id: gone.id }, data: { deactivatedAt: new Date() } });
    as(boss);
    expect(await teams.addTeamMember(team.id, gone.id)).toEqual({ success: false, error: 'unknown-user' });
    expect(await teams.setTeamLead(team.id, gone.id, true)).toEqual({ success: false, error: 'unknown-user' });
    expect(await access.setProjectMemberRoles(project.id, gone.id, ['editor'])).toEqual({ success: false, error: 'unknown-user' });
    expect(await prisma.teamMember.count()).toBe(0);
    expect(await prisma.projectMemberGrant.count()).toBe(0);
  });
});
