// The local user (CLI local mode's signed-in admin) is only ever valid in local mode: a local
// backup restored onto a team server carries its sessions and API keys, which must not work
// there. Mirrors the dev-fallback rule.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: unknown } = { current: null };
vi.mock('next-auth', async (importOriginal) => ({ ...(await importOriginal<object>()), getServerSession: async () => sessionRef.current }));

const guard = await import('@/lib/auth-guard');
const { LOCAL_USER_ID } = await import('@/lib/local-mode');
const { prisma } = await import('@/lib/prisma');
const { generateApiKey, hashApiKey } = await import('@/lib/api-key');
const { resetUnitTestDb } = await import('../support/reset-db');

const localMode = () => {
  vi.stubEnv('SCREEN_SPEC_LOCAL', '1');
  vi.stubEnv('NEXTAUTH_URL', 'http://127.0.0.1:3911');
};
const teamMode = () => {
  vi.stubEnv('SCREEN_SPEC_LOCAL', '');
  vi.stubEnv('NEXTAUTH_URL', 'https://spec.example.com');
};

beforeEach(async () => {
  await resetUnitTestDb();
  await prisma.user.create({ data: { id: LOCAL_USER_ID, name: 'Local', role: 'admin' } });
});

afterEach(() => {
  vi.unstubAllEnvs();
  sessionRef.current = null;
});

describe('a session of the local user', () => {
  const localSession = { user: { id: LOCAL_USER_ID, role: 'admin', githubLogin: null, deactivated: false } };

  it('is signed out when local mode is off', async () => {
    teamMode();
    sessionRef.current = localSession;
    await expect(guard.requireSession()).rejects.toBeInstanceOf(guard.UnauthorizedError);
    expect(await guard.getOptionalSession()).toBeNull();
  });

  it('is signed in under local mode', async () => {
    localMode();
    sessionRef.current = localSession;
    await expect(guard.requireSession()).resolves.toMatchObject({ id: LOCAL_USER_ID, role: 'admin' });
  });

  it('control: another user\'s session is unaffected when local mode is off', async () => {
    teamMode();
    sessionRef.current = { user: { id: 'someone', role: 'editor', githubLogin: 'someone', deactivated: false } };
    await expect(guard.requireSession()).resolves.toMatchObject({ id: 'someone' });
  });
});

describe('an API key of the local user', () => {
  const request = (key: string) => new Request('https://spec.example.com/api/mcp', { headers: { authorization: `Bearer ${key}`, 'x-real-ip': '203.0.113.9' } });

  async function localKey() {
    const { plaintextKey } = generateApiKey();
    await prisma.apiKey.create({ data: { userId: LOCAL_USER_ID, name: 'bridge', keyHash: hashApiKey(plaintextKey) } });
    return plaintextKey;
  }

  it('is refused when local mode is off', async () => {
    teamMode();
    await expect(guard.requireApiKey(request(await localKey()))).rejects.toBeInstanceOf(guard.UnauthorizedError);
  });

  it('is accepted under local mode', async () => {
    localMode();
    await expect(guard.requireApiKey(request(await localKey()))).resolves.toMatchObject({ id: LOCAL_USER_ID });
  });
});
