import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaAdapter } from '@next-auth/prisma-adapter';
import { prisma } from '@/lib/prisma';
import { authOptions } from '@/lib/auth';
import { PreAddedClaimError, mayUserSignIn, withPreAddedClaim } from '@/lib/org-sign-in';
import { createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function linkGithub(userId: string, providerAccountId: string) {
  await prisma.account.create({ data: { userId, type: 'oauth', provider: 'github', providerAccountId } });
}

const ask = (login: string | null, providerAccountId: string | null, adminLogins = '') => mayUserSignIn(prisma, { login, providerAccountId, adminLogins });

describe('mayUserSignIn', () => {
  beforeEach(resetUnitTestDb);

  it('admits a pre-added active row, matching the login case-insensitively', async () => {
    await createTestUser({ role: 'member', githubLogin: 'Alice', grantExisting: false });
    expect(await ask('alice', '111')).toBe(true);
  });

  it('refuses an unknown login (fail-closed) and a missing login', async () => {
    expect(await ask('stranger', '222')).toBe(false);
    expect(await ask(null, null)).toBe(false);
  });

  it('refuses a deactivated row', async () => {
    const u = await createTestUser({ role: 'member', githubLogin: 'dora', grantExisting: false });
    await prisma.user.update({ where: { id: u.id }, data: { deactivatedAt: new Date() } });
    expect(await ask('dora', '333')).toBe(false);
  });

  it('admits a returning user by their linked GitHub account even after a rename', async () => {
    const u = await createTestUser({ role: 'member', githubLogin: 'old-name', grantExisting: false });
    await linkGithub(u.id, '444');
    expect(await ask('new-name', '444')).toBe(true);
    await prisma.user.update({ where: { id: u.id }, data: { deactivatedAt: new Date() } });
    expect(await ask('new-name', '444')).toBe(false);
  });

  it('refuses a newcomer whose login matches a row already linked to another GitHub account', async () => {
    const u = await createTestUser({ role: 'member', githubLogin: 'recycled', grantExisting: false });
    await linkGithub(u.id, '555');
    expect(await ask('recycled', '999')).toBe(false);
  });

  it('bootstraps an ADMIN_GITHUB_LOGINS login that has no row at all, and only then', async () => {
    expect(await ask('Boss', '666', 'boss, other')).toBe(true);
    const u = await createTestUser({ role: 'member', githubLogin: 'boss', grantExisting: false });
    await prisma.user.update({ where: { id: u.id }, data: { deactivatedAt: new Date() } });
    expect(await ask('boss', '666', 'boss')).toBe(false);
  });
});

describe('withPreAddedClaim', () => {
  beforeEach(resetUnitTestDb);
  const adapter = () => withPreAddedClaim(PrismaAdapter(prisma), prisma);
  const profileUser = (githubLogin: string) => ({ name: 'Real Name', email: `${githubLogin.toLowerCase()}@example.com`, image: 'https://img', emailVerified: null, githubLogin, role: 'member' });

  it('claims the pre-added row: same id, profile fields filled, role kept, account links to it', async () => {
    const pre = await createTestUser({ role: 'admin', githubLogin: 'erin', name: 'erin', grantExisting: false });
    const a = adapter();
    const created = await a.createUser!(profileUser('Erin') as never);
    expect(created.id).toBe(pre.id);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: pre.id } });
    expect(row).toMatchObject({ name: 'Real Name', email: 'erin@example.com', image: 'https://img', githubLogin: 'Erin', role: 'admin' });
    await a.linkAccount!({ userId: created.id, type: 'oauth', provider: 'github', providerAccountId: '777' } as never);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.account.count({ where: { userId: pre.id } })).toBe(1);
  });

  it('creates a fresh row when nothing matches (the ADMIN_GITHUB_LOGINS bootstrap case)', async () => {
    const created = await adapter().createUser!(profileUser('frank') as never);
    expect(await prisma.user.count()).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: created.id } })).githubLogin).toBe('frank');
  });

  it('never claims a deactivated row or a row that already has an account, and creates nothing', async () => {
    const gone = await createTestUser({ role: 'member', githubLogin: 'gina', grantExisting: false });
    await prisma.user.update({ where: { id: gone.id }, data: { deactivatedAt: new Date() } });
    const taken = await createTestUser({ role: 'member', githubLogin: 'hank', grantExisting: false });
    await linkGithub(taken.id, '888');

    await expect(adapter().createUser!(profileUser('gina') as never)).rejects.toThrow(PreAddedClaimError);
    await expect(adapter().createUser!(profileUser('gina') as never)).rejects.toThrow(/is deactivated/);
    await expect(adapter().createUser!(profileUser('hank') as never)).rejects.toThrow(/already linked/);
    expect(await prisma.user.count()).toBe(2);
  });

  it('refuses a case-variant of a deactivated login instead of creating a second row', async () => {
    const carol = await createTestUser({ role: 'member', githubLogin: 'Carol', grantExisting: false });
    await prisma.user.update({ where: { id: carol.id }, data: { deactivatedAt: new Date() } });

    await expect(adapter().createUser!(profileUser('carol') as never)).rejects.toThrow(/is deactivated/);
    expect(await prisma.user.count()).toBe(1);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: carol.id } })).githubLogin).toBe('Carol');
  });

  it('refuses to link a second GitHub account to a row that already has one', async () => {
    const pre = await createTestUser({ role: 'member', githubLogin: 'ivy', grantExisting: false });
    const a = adapter();
    await a.linkAccount!({ userId: pre.id, type: 'oauth', provider: 'github', providerAccountId: '1001' } as never);
    await expect(
      a.linkAccount!({ userId: pre.id, type: 'oauth', provider: 'github', providerAccountId: '1002' } as never),
    ).rejects.toThrow(/already has a GitHub account linked/);
    expect(await prisma.account.findMany({ where: { userId: pre.id }, select: { providerAccountId: true } })).toEqual([{ providerAccountId: '1001' }]);
  });
});

// ruling R9: a pre-added row whose login is in ADMIN_GITHUB_LOGINS IS promoted on its first sign-in.
// withPreAddedClaim hands next-auth the claimed row from createUser, and next-auth then fires
// events.createUser with it, exactly as for a fresh row.
describe('ADMIN_GITHUB_LOGINS bootstrap on a claimed pre-added row', () => {
  beforeEach(resetUnitTestDb);
  afterEach(() => vi.unstubAllEnvs());
  const profileUser = (githubLogin: string) => ({ name: 'Real Name', email: `${githubLogin.toLowerCase()}@example.com`, image: null, emailVerified: null, githubLogin, role: 'member' });
  const claimThenCreateEvent = async (githubLogin: string) => {
    const user = await withPreAddedClaim(PrismaAdapter(prisma), prisma).createUser!(profileUser(githubLogin) as never);
    await authOptions.events!.createUser!({ user } as never);
    return user;
  };

  it('promotes a pre-added row no admin has set a role on (roleSetBy null)', async () => {
    vi.stubEnv('ADMIN_GITHUB_LOGINS', 'someone, Pat');
    const pre = await createTestUser({ role: 'member', githubLogin: 'pat', grantExisting: false });
    const user = await claimThenCreateEvent('Pat');
    expect(user.id).toBe(pre.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: pre.id } })).role).toBe('admin');
  });

  it('leaves a pre-added row alone once an admin has set its role', async () => {
    vi.stubEnv('ADMIN_GITHUB_LOGINS', 'quinn');
    const boss = await createTestUser({ role: 'admin', grantExisting: false });
    const pre = await createTestUser({ role: 'member', githubLogin: 'quinn', grantExisting: false });
    await prisma.user.update({ where: { id: pre.id }, data: { roleSetBy: boss.id } });
    await claimThenCreateEvent('quinn');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: pre.id } })).role).toBe('member');
  });
});

describe('warnIfRetiredAllowlistSet', () => {
  afterEach(() => vi.restoreAllMocks());

  it('warns once per process while ALLOWED_GITHUB_LOGINS is still set, and never when it is unset', async () => {
    // A fresh module instance: lib/auth.ts (imported above) already called it once at load.
    vi.resetModules();
    const { warnIfRetiredAllowlistSet } = await import('@/lib/org-sign-in');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warnIfRetiredAllowlistSet(undefined);
    warnIfRetiredAllowlistSet('');
    expect(warn).not.toHaveBeenCalled();
    warnIfRetiredAllowlistSet('alice,bob');
    warnIfRetiredAllowlistSet('alice,bob');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/ALLOWED_GITHUB_LOGINS[^]*no longer read[^]*import-allowed-logins/);
  });
});

describe('events.signIn rename sync', () => {
  beforeEach(resetUnitTestDb);
  const signInEvent = (user: { id: string; githubLogin: string | null }, login: string) =>
    authOptions.events!.signIn!({ user, profile: { login }, account: null } as never);

  it('stores the new GitHub login after a rename', async () => {
    const u = await createTestUser({ role: 'member', githubLogin: 'old-name', grantExisting: false });
    await signInEvent(u, 'new-name');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).githubLogin).toBe('new-name');
  });

  it('keeps the old login when another row already holds the new one in any case', async () => {
    const u = await createTestUser({ role: 'member', githubLogin: 'old-name', grantExisting: false });
    await createTestUser({ role: 'member', githubLogin: 'Taken', grantExisting: false });
    await signInEvent(u, 'taken');
    await signInEvent(u, 'Taken');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).githubLogin).toBe('old-name');
    expect(await prisma.user.count({ where: { githubLogin: { equals: 'taken', mode: 'insensitive' } } })).toBe(1);
  });
});
