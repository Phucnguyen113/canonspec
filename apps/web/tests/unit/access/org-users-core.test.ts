import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { deactivateUserCore, findUserByLogin, lockActiveUser, normalizeGithubLogin, reactivateUserCore } from '@/lib/org-users-core';
import { createTestProject, createTestTeam, createTestUser, grantProject } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('normalizeGithubLogin', () => {
  it('trims, drops a leading @ and keeps the case as typed', () => {
    expect(normalizeGithubLogin('  @Alice-B  ')).toBe('Alice-B');
  });
  it('refuses what GitHub would refuse', () => {
    for (const bad of ['', '   ', '-alice', 'alice-', 'al--ice', 'al ice', 'a'.repeat(40), 'ali_ce', 'alice@x.com']) {
      expect(normalizeGithubLogin(bad)).toBeNull();
    }
  });
});

describe('org users core', () => {
  beforeEach(resetUnitTestDb);

  it('finds a user by login whatever the case', async () => {
    const user = await createTestUser({ role: 'member', githubLogin: 'Alice', grantExisting: false });
    expect((await findUserByLogin(prisma, 'alice'))?.id).toBe(user.id);
    expect((await findUserByLogin(prisma, 'ALICE'))?.id).toBe(user.id);
    expect(await findUserByLogin(prisma, 'bob')).toBeNull();
  });

  it('deactivation removes sessions, grants and memberships, revokes keys, keeps the row', async () => {
    const admin = await createTestUser({ role: 'admin', grantExisting: false });
    const user = await createTestUser({ role: 'member', githubLogin: 'carol', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    await grantProject(user.id, project.id, ['editor']);
    await createTestTeam({ memberIds: [user.id] });
    await prisma.session.create({ data: { userId: user.id, sessionToken: 'tok-carol', expires: new Date(Date.now() + 86_400_000) } });
    await prisma.apiKey.create({ data: { userId: user.id, name: 'k', keyHash: 'hash-carol' } });

    expect(await deactivateUserCore(prisma, user.id, admin.id)).toBe('deactivated');

    const row = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(row.deactivatedAt).toBeInstanceOf(Date);
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.projectMemberGrant.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.teamMember.count({ where: { userId: user.id } })).toBe(0);
    expect(await prisma.apiKey.count({ where: { userId: user.id, revokedAt: null } })).toBe(0);
    expect(await deactivateUserCore(prisma, user.id, admin.id)).toBe('already');
  });

  it('a deactivated admin is demoted, so reactivating never silently restores admin', async () => {
    const actor = await createTestUser({ role: 'admin', grantExisting: false });
    const other = await createTestUser({ role: 'admin', grantExisting: false });
    expect(await deactivateUserCore(prisma, other.id, actor.id)).toBe('deactivated');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: other.id } })).role).toBe('member');
    expect(await reactivateUserCore(prisma, other.id)).toBe('reactivated');
    const back = await prisma.user.findUniqueOrThrow({ where: { id: other.id } });
    expect(back.deactivatedAt).toBeNull();
    expect(back.role).toBe('member');
    expect(await reactivateUserCore(prisma, other.id)).toBe('already');
  });

  it('never deactivates the last active admin', async () => {
    const only = await createTestUser({ role: 'admin', grantExisting: false });
    expect(await deactivateUserCore(prisma, only.id, null)).toBe('last-admin');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: only.id } })).deactivatedAt).toBeNull();
  });

  it('does not count the dev fallback admin row as another admin', async () => {
    const only = await createTestUser({ role: 'admin', grantExisting: false });
    await prisma.user.create({ data: { id: 'dev-fallback-user', name: 'Dev (no login yet)', role: 'admin' } });
    expect(await deactivateUserCore(prisma, only.id, null)).toBe('last-admin');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: only.id } })).deactivatedAt).toBeNull();
  });

  it('two admins deactivating each other at once leave one admin standing', async () => {
    const a = await createTestUser({ role: 'admin', grantExisting: false });
    const b = await createTestUser({ role: 'admin', grantExisting: false });
    const outcomes = await Promise.all([deactivateUserCore(prisma, b.id, a.id), deactivateUserCore(prisma, a.id, b.id)]);
    expect(outcomes.sort()).toEqual(['deactivated', 'last-admin']);
    expect(await prisma.user.count({ where: { role: 'admin', deactivatedAt: null } })).toBe(1);
  });

  it('unknown ids answer not-found', async () => {
    expect(await deactivateUserCore(prisma, 'nope', null)).toBe('not-found');
    expect(await reactivateUserCore(prisma, 'nope')).toBe('not-found');
  });

  it('lockActiveUser is true only for an active row', async () => {
    const active = await createTestUser({ role: 'member', grantExisting: false });
    const gone = await createTestUser({ role: 'member', grantExisting: false });
    await prisma.user.update({ where: { id: gone.id }, data: { deactivatedAt: new Date() } });
    const result = await prisma.$transaction(async (tx) => [await lockActiveUser(tx, active.id), await lockActiveUser(tx, gone.id), await lockActiveUser(tx, 'nope')]);
    expect(result).toEqual([true, false, false]);
  });
});
