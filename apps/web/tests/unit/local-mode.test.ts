// Local sign-in (CLI local mode): inert unless SCREEN_SPEC_LOCAL=1 on a loopback NEXTAUTH_URL.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { LOCAL_USER_ID, localModeEnabled } = await import('@/lib/local-mode');
const { GET } = await import('@/app/api/local-session/route');
const { resetUnitTestDb } = await import('./support/reset-db');

const saved = { local: process.env.SCREEN_SPEC_LOCAL, url: process.env.NEXTAUTH_URL };

beforeEach(async () => {
  await resetUnitTestDb();
  process.env.SCREEN_SPEC_LOCAL = '1';
  process.env.NEXTAUTH_URL = 'http://127.0.0.1:3911';
});

afterEach(() => {
  for (const [key, value] of [['SCREEN_SPEC_LOCAL', saved.local], ['NEXTAUTH_URL', saved.url]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

// Next hands the handler a URL built from its internal bind address; the client's Host header
// is what the check reads.
const call = (query = '', host: string | null = '127.0.0.1:3911') =>
  GET(new Request(`http://127.0.0.1:45678/api/local-session${query}`, { headers: host ? { host } : {} }));

describe('localModeEnabled', () => {
  it('is off unless SCREEN_SPEC_LOCAL=1 and NEXTAUTH_URL is loopback', () => {
    expect(localModeEnabled({ SCREEN_SPEC_LOCAL: '1', NEXTAUTH_URL: 'http://127.0.0.1:3911' })).toBe(true);
    expect(localModeEnabled({ SCREEN_SPEC_LOCAL: '1', NEXTAUTH_URL: 'http://localhost:3911' })).toBe(true);
    expect(localModeEnabled({ SCREEN_SPEC_LOCAL: '1', NEXTAUTH_URL: 'https://spec.example.com' })).toBe(false);
    expect(localModeEnabled({ SCREEN_SPEC_LOCAL: '1', NEXTAUTH_URL: 'not a url' })).toBe(false);
    expect(localModeEnabled({ SCREEN_SPEC_LOCAL: '1' })).toBe(false);
    expect(localModeEnabled({ NEXTAUTH_URL: 'http://127.0.0.1:3911' })).toBe(false);
  });
});

describe('GET /api/local-session', () => {
  it('answers 404 when local mode is off', async () => {
    delete process.env.SCREEN_SPEC_LOCAL;
    const res = await call();
    expect(res.status).toBe(404);
    expect(await prisma.session.count()).toBe(0);
  });

  it.each([['attacker.example:3911'], [null]])('answers 404 for Host %s and creates no session', async (host) => {
    const res = await call('', host);
    expect(res.status).toBe(404);
    expect(await prisma.session.count()).toBe(0);
  });

  it('creates an admin session and sets the cookie', async () => {
    await prisma.user.create({ data: { id: LOCAL_USER_ID, name: 'Old', role: 'editor' } });

    const res = await call();

    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
    const cookie = res.headers.get('set-cookie') ?? '';
    const token = /^next-auth\.session-token=([0-9a-f]{64});/.exec(cookie)?.[1];
    expect(token).toBeTruthy();
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('Max-Age=2592000');
    const session = await prisma.session.findUnique({ where: { sessionToken: token! }, include: { user: true } });
    expect(session?.userId).toBe(LOCAL_USER_ID);
    expect(session?.user.role).toBe('admin');
    expect(session!.expires.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });

  it('follows a same-site relative callbackUrl', async () => {
    const res = await call(`?callbackUrl=${encodeURIComponent('/en/projects?x=1')}`);
    expect(res.headers.get('location')).toBe('/en/projects?x=1');
  });

  it.each(['//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '/.//evil.example', '/..//evil.example', '/x/..//evil.example', '/%2e//evil.example', '/.%2e//evil.example', '/./\\evil.example', 'https://evil.example', 'evil'])(
    'ignores the off-site callbackUrl %s',
    async (callbackUrl) => {
      const res = await call(`?callbackUrl=${encodeURIComponent(callbackUrl)}`);
      expect(res.headers.get('location')).toBe('/');
    },
  );
});
