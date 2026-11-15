// Local sign-in (CLI local mode): inert unless SCREEN_SPEC_LOCAL=1 on a loopback NEXTAUTH_URL.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { LOCAL_USER_ID, localModeEnabled } = await import('@/lib/local-mode');
const { GET } = await import('@/app/api/local-session/route');
const { resetUnitTestDb } = await import('./support/reset-db');

const ENV_KEYS = ['SCREEN_SPEC_LOCAL', 'NEXTAUTH_URL', 'SCREEN_SPEC_UI_TOKEN'] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const UI_TOKEN = 'ui-token-for-tests-0123456789abcdefABCDEF_-xyz';

beforeEach(async () => {
  await resetUnitTestDb();
  process.env.SCREEN_SPEC_LOCAL = '1';
  process.env.NEXTAUTH_URL = 'http://127.0.0.1:3911';
  process.env.SCREEN_SPEC_UI_TOKEN = UI_TOKEN;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const withToken = (query = '', token = UI_TOKEN) =>
  `?token=${encodeURIComponent(token)}${query ? `&${query.replace(/^\?/, '')}` : ''}`;

// Next hands the handler a URL built from its internal bind address; the client's Host header
// is what the check reads.
const call = (query = withToken(), host: string | null = '127.0.0.1:3911', headers: Record<string, string> = {}) =>
  GET(new Request(`http://127.0.0.1:45678/api/local-session${query}`, { headers: { ...(host ? { host } : {}), ...headers } }));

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
    const res = await call(withToken(), host);
    expect(res.status).toBe(404);
    expect(await prisma.session.count()).toBe(0);
  });

  // Another OS user of the machine can reach loopback too; only `screen-spec ui` knows the token.
  it.each([
    ['no token', ''],
    ['an empty token', '?token='],
    ['a wrong token', withToken('', 'not-the-token')],
    ['a token one character short', withToken('', UI_TOKEN.slice(0, -1))],
  ])('sends a request with %s to the page that says to run screen-spec ui, and creates no session', async (_label, query) => {
    const res = await call(query);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/signin');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await prisma.session.count()).toBe(0);
  });

  it('never signs in while the launcher set no token', async () => {
    delete process.env.SCREEN_SPEC_UI_TOKEN;
    for (const query of ['', '?token=', withToken()]) {
      const res = await call(query);
      expect(res.headers.get('location')).toBe('/signin');
    }
    expect(await prisma.session.count()).toBe(0);
  });

  // An <img src>, an iframe or a fetch from another site never mints a session, even with the
  // token; a user who followed such a link lands on the page that says to run screen-spec ui.
  it.each([
    ['cross-site', { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }],
    ['cross-site', { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }],
    ['cross-site', { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }],
    ['cross-site', {}],
    ['same-site', { 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }],
    ['same-site', {}],
  ])('sends a %s request %o to the sign-in page and creates no session', async (site, more) => {
    const res = await call(withToken(), '127.0.0.1:3911', { 'sec-fetch-site': site, ...more });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/signin');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await prisma.session.count()).toBe(0);
  });

  // `screen-spec ui --open` opens a local file that redirects to the token link, so the browser
  // marks that top-level navigation cross-site (a file: page is another site).
  it('signs in a cross-site top-level navigation that carries the token', async () => {
    const res = await call(withToken(), '127.0.0.1:3911', {
      'sec-fetch-site': 'cross-site',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
    });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
    expect(res.headers.get('set-cookie')).toMatch(/^next-auth\.session-token=/);
    expect(await prisma.session.count()).toBe(1);
  });

  it.each(['none', 'same-origin'])('signs in a request with Sec-Fetch-Site %s', async (site) => {
    const res = await call(withToken(), '127.0.0.1:3911', { 'sec-fetch-site': site });
    expect(res.status).toBe(303);
    expect(res.headers.get('set-cookie')).toMatch(/^next-auth\.session-token=/);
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
    const res = await call(withToken(`callbackUrl=${encodeURIComponent('/en/projects?x=1')}`));
    expect(res.headers.get('location')).toBe('/en/projects?x=1');
  });

  it.each(['//evil.example', '/\\evil.example', '/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '/.//evil.example', '/..//evil.example', '/x/..//evil.example', '/%2e//evil.example', '/.%2e//evil.example', '/./\\evil.example', 'https://evil.example', 'evil'])(
    'ignores the off-site callbackUrl %s',
    async (callbackUrl) => {
      const res = await call(withToken(`callbackUrl=${encodeURIComponent(callbackUrl)}`));
      expect(res.headers.get('location')).toBe('/');
    },
  );
});
