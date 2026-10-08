import { afterEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: unknown } = { current: null };
vi.mock('next-auth', async (importOriginal) => ({ ...(await importOriginal<object>()), getServerSession: async () => sessionRef.current }));

const guard = await import('@/lib/auth-guard');
const { prisma } = await import('@/lib/prisma');

describe('a deactivated session', () => {
  it('is treated as signed out', async () => {
    sessionRef.current = { user: { id: 'u1', role: 'member', githubLogin: 'x', deactivated: true } };
    await expect(guard.requireSession()).rejects.toBeInstanceOf(guard.UnauthorizedError);
  });
  it('an active one still resolves', async () => {
    sessionRef.current = { user: { id: 'u2', role: 'member', githubLogin: 'y', deactivated: false } };
    await expect(guard.requireSession()).resolves.toMatchObject({ id: 'u2' });
  });
});

describe('with the dev fallback switched on', () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    // The fallback upserts its own User row; leave the shared unit DB as we found it.
    await prisma.user.deleteMany({ where: { id: guard.DEV_FALLBACK_USER_ID } });
  });

  const enableFallback = () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_DEV_AUTH_FALLBACK', '1');
  };

  it('a deactivated session is still signed out, never the fallback admin', async () => {
    enableFallback();
    sessionRef.current = { user: { id: 'u3', role: 'member', githubLogin: 'z', deactivated: true } };
    await expect(guard.requireSession()).rejects.toBeInstanceOf(guard.UnauthorizedError);
    expect(await prisma.user.count({ where: { id: guard.DEV_FALLBACK_USER_ID } })).toBe(0);
  });

  it('control: with no session at all the fallback does take over (so the stubbing is live)', async () => {
    enableFallback();
    sessionRef.current = null;
    await expect(guard.requireSession()).resolves.toMatchObject({ id: guard.DEV_FALLBACK_USER_ID, role: 'admin' });
  });
});
