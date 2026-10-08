import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { applyAllowlistImport, planAllowlistImport } from '@/lib/org-users-core';
import { createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('allowlist import', () => {
  beforeEach(resetUnitTestDb);

  it('refuses an empty list instead of deactivating everyone', async () => {
    await expect(planAllowlistImport(prisma, '  , ')).rejects.toThrow(/empty/);
    await expect(planAllowlistImport(prisma, undefined)).rejects.toThrow(/empty/);
  });

  it('creates rows for listed logins that never signed in, and deactivates people taken off the list', async () => {
    const admin = await createTestUser({ role: 'admin', githubLogin: 'Boss', grantExisting: false });
    const stays = await createTestUser({ role: 'member', githubLogin: 'Stays', grantExisting: false });
    const removed = await createTestUser({ role: 'member', githubLogin: 'removed', grantExisting: false });
    const devLike = await createTestUser({ role: 'admin', grantExisting: false }); // githubLogin null: untouched

    const plan = await planAllowlistImport(prisma, 'boss, stays,NewPerson, newperson');
    expect(plan).toEqual({ create: ['NewPerson'], deactivate: [{ id: removed.id, githubLogin: 'removed' }], adminOnly: [] });

    const result = await applyAllowlistImport(prisma, plan);
    expect(result).toEqual({ created: ['NewPerson'], deactivated: ['removed'], skipped: [] });
    expect((await prisma.user.findFirstOrThrow({ where: { githubLogin: 'NewPerson' } })).deactivatedAt).toBeNull();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: removed.id } })).deactivatedAt).toBeInstanceOf(Date);
    for (const id of [admin.id, stays.id, devLike.id]) {
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).deactivatedAt).toBeNull();
    }
  });

  it('is idempotent', async () => {
    await createTestUser({ role: 'admin', githubLogin: 'boss', grantExisting: false });
    await applyAllowlistImport(prisma, await planAllowlistImport(prisma, 'boss,new'));
    const snapshot = async () => (await prisma.user.findMany({ orderBy: { githubLogin: 'asc' }, select: { githubLogin: true, deactivatedAt: true } }));
    const before = await snapshot();
    const second = await applyAllowlistImport(prisma, await planAllowlistImport(prisma, 'boss,new'));
    expect(second).toEqual({ created: [], deactivated: [], skipped: [] });
    expect(await snapshot()).toEqual(before);
    expect(await planAllowlistImport(prisma, 'boss,new')).toEqual({ create: [], deactivate: [], adminOnly: [] });
  });

  it('leaves an already-deactivated user alone, listed or not', async () => {
    await createTestUser({ role: 'admin', githubLogin: 'boss', grantExisting: false });
    const listedGone = await createTestUser({ role: 'member', githubLogin: 'ListedGone', grantExisting: false });
    const unlistedGone = await createTestUser({ role: 'member', githubLogin: 'unlistedgone', grantExisting: false });
    const when = new Date('2026-01-01T00:00:00Z');
    await prisma.user.updateMany({ where: { id: { in: [listedGone.id, unlistedGone.id] } }, data: { deactivatedAt: when } });

    const plan = await planAllowlistImport(prisma, 'boss,listedgone');
    expect(plan).toEqual({ create: [], deactivate: [], adminOnly: [] });
    await applyAllowlistImport(prisma, plan);
    for (const id of [listedGone.id, unlistedGone.id]) {
      expect((await prisma.user.findUniqueOrThrow({ where: { id } })).deactivatedAt).toEqual(when);
    }
    expect(await prisma.user.count({ where: { githubLogin: { equals: 'listedgone', mode: 'insensitive' } } })).toBe(1);
  });

  it('skips, never deactivates, the last active admin', async () => {
    const onlyAdmin = await createTestUser({ role: 'admin', githubLogin: 'solo', grantExisting: false });
    const result = await applyAllowlistImport(prisma, await planAllowlistImport(prisma, 'someone-else'));
    expect(result.skipped).toEqual([{ githubLogin: 'solo', reason: 'last-admin' }]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: onlyAdmin.id } })).deactivatedAt).toBeNull();
  });

  // After phase 3 a login in ADMIN_GITHUB_LOGINS with no row signs in (as admin) whether or not
  // it was in ALLOWED_GITHUB_LOGINS -- which used to gate it. The plan names those people.
  it('reports ADMIN_GITHUB_LOGINS entries with no row that are not on the allowlist, and changes nothing for them', async () => {
    await createTestUser({ role: 'admin', githubLogin: 'Boss', grantExisting: false });
    const gone = await createTestUser({ role: 'member', githubLogin: 'OldAdmin', grantExisting: false });
    await prisma.user.update({ where: { id: gone.id }, data: { deactivatedAt: new Date() } });

    // Matched the way the sign-in bootstrap (isGithubLoginAllowed) matches: trimmed, any case.
    // '@Bea' and 'not a login' can never equal a GitHub login, so they admit nobody.
    const plan = await planAllowlistImport(prisma, 'boss,listed', ' boss, Listed ,Zed, oldadmin, zed, Ann, @Bea, not a login,');
    expect(plan.adminOnly).toEqual(['Ann', 'Zed']);
    expect(plan.create).toEqual(['listed']);

    await applyAllowlistImport(prisma, plan);
    for (const login of ['Ann', 'Zed']) {
      expect(await prisma.user.count({ where: { githubLogin: { equals: login, mode: 'insensitive' } } })).toBe(0);
    }
    expect((await planAllowlistImport(prisma, 'boss,listed')).adminOnly).toEqual([]);
  });
});
