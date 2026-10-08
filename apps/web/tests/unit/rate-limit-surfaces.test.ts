// lib/rate-limit.ts wired into the two API-key surfaces: the plugin routes (pluginRoute) and the
// MCP tool guard, plus the bad-key lockout inside requireApiKey. The limiter itself is covered by
// rate-limit.test.ts; these check the HTTP/tool-result shape a refused caller actually sees.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionUser } from '@/lib/auth-guard';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const { prisma } = await import('@/lib/prisma');
const me = await import('@/app/api/plugin/me/route');
const { makeToolGuard } = await import('@/lib/mcp/tool-guard');
const { resetRateLimits } = await import('@/lib/rate-limit');
const { resetUnitTestDb } = await import('./support/reset-db');
const { createPluginActor, pluginRequest, routeContext } = await import('./support/plugin-api');

const ACTOR: SessionUser = { id: 'user-1', role: 'admin', githubLogin: 'octocat' };
const ok = async () => ({ content: [{ type: 'text' as const, text: 'done' }] });

beforeEach(async () => {
  await resetUnitTestDb();
  resetRateLimits();
  vi.stubEnv('RATE_LIMIT_MODE', 'enforce');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function fromIp(request: Request, ip: string): Request {
  request.headers.set('x-real-ip', ip);
  return request;
}

describe('plugin routes', () => {
  it('answer 429 rate_limited with Retry-After and CORS once the user is over budget', async () => {
    vi.stubEnv('RATE_LIMIT_PLUGIN', '2/60');
    const { key } = await createPluginActor('editor');

    for (let i = 0; i < 2; i++) expect((await me.GET(pluginRequest(key, '/me'), routeContext({}))).status).toBe(200);
    const res = await me.GET(pluginRequest(key, '/me'), routeContext({}));

    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect((await res.json()).error.code).toBe('rate_limited');
    const outcomes = (await prisma.usageEvent.findMany({ orderBy: { createdAt: 'asc' } })).map((e) => e.outcome);
    expect(outcomes).toEqual(['ok', 'ok', 'business']);
  });

  it('lock an address out after 20 bad keys, even for a good key, but not other addresses', async () => {
    const { key } = await createPluginActor('editor');
    for (let i = 0; i < 20; i++) {
      expect((await me.GET(fromIp(pluginRequest('xfs_wrong', '/me'), '1.2.3.4'), routeContext({}))).status).toBe(401);
    }

    const locked = await me.GET(fromIp(pluginRequest(key, '/me'), '1.2.3.4'), routeContext({}));
    expect(locked.status).toBe(429);
    expect(locked.headers.get('retry-after')).toBe('900');
    expect((await me.GET(fromIp(pluginRequest(key, '/me'), '5.6.7.8'), routeContext({}))).status).toBe(200);
  });

  it('only warn in log mode', async () => {
    vi.stubEnv('RATE_LIMIT_MODE', 'log');
    vi.stubEnv('RATE_LIMIT_PLUGIN', '1/60');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { key } = await createPluginActor('editor');

    for (let i = 0; i < 3; i++) expect((await me.GET(pluginRequest(key, '/me'), routeContext({}))).status).toBe(200);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('would refuse plugin'));
    warn.mockRestore();
  });
});

describe('MCP tool guard', () => {
  it('refuses a write over budget as a business error, without running the tool', async () => {
    vi.stubEnv('RATE_LIMIT_MCP_WRITE', '1/60');
    const guard = makeToolGuard(ACTOR, 'write');
    const fn = vi.fn(ok);

    await guard('create_spec_item', undefined, fn);
    const refused = await guard('create_spec_item', undefined, fn);

    expect(fn).toHaveBeenCalledTimes(1);
    expect(refused.isError).toBe(true);
    expect(refused.content).toEqual([{ type: 'text', text: 'rate limited -- too many calls, retry in 60s' }]);
    const outcomes = (await prisma.usageEvent.findMany({ orderBy: { createdAt: 'asc' } })).map((e) => e.outcome);
    expect(outcomes).toEqual(['ok', 'business']);
  });

  it('keeps reads off the write budget, and gives image tools their own', async () => {
    vi.stubEnv('RATE_LIMIT_MCP_WRITE', '1/60');
    vi.stubEnv('RATE_LIMIT_MCP_IMAGE', '1/60');
    const read = makeToolGuard(ACTOR);
    await makeToolGuard(ACTOR, 'write')('create_spec_item', undefined, ok);

    expect((await read('get_screen_spec', undefined, ok)).isError).toBeUndefined();
    expect((await read('get_design_image', undefined, ok)).isError).toBeUndefined();
    expect((await read('get_design_image_annotated', undefined, ok)).isError).toBe(true);
    expect((await read('get_screen_spec', undefined, ok)).isError).toBeUndefined();
  });
});
