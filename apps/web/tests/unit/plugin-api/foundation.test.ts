import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const { prisma } = await import('@/lib/prisma');
const me = await import('@/app/api/plugin/me/route');
const projects = await import('@/app/api/plugin/projects/route');
const screens = await import('@/app/api/plugin/projects/[projectId]/screens/route');
const { createTestProject, createTestScreen, grantProject } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { createPluginActor, pluginRequest, routeContext } = await import('../support/plugin-api');
const { DEV_FALLBACK_USER_ID } = await import('@/lib/auth-guard');
const { generateApiKey, hashApiKey } = await import('@/lib/api-key');

beforeEach(async () => {
  await resetUnitTestDb();
});

describe('plugin API auth and transport', () => {
  it('answers a valid editor key with the user, and allows any origin', async () => {
    const { user, key } = await createPluginActor('editor');

    const res = await me.GET(pluginRequest(key, '/me'), routeContext({}));

    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    // latestPlugin depends on what is built on disk; plugin-download.test.ts covers it.
    expect(await res.json()).toMatchObject({ id: user.id, name: 'Plugin editor', role: 'editor' });
  });

  it('answers a missing key and a revoked key with 401 unauthorized', async () => {
    const { key, apiKeyId } = await createPluginActor('editor');
    await prisma.apiKey.update({ where: { id: apiKeyId }, data: { revokedAt: new Date() } });

    for (const request of [pluginRequest(null, '/me'), pluginRequest(key, '/me')]) {
      const res = await me.GET(request, routeContext({}));
      expect(res.status).toBe(401);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect((await res.json()).error.code).toBe('unauthorized');
    }
  });

  it('answers a deactivated user\'s still-unrevoked key with 401', async () => {
    const { user, key } = await createPluginActor('editor');
    await prisma.user.update({ where: { id: user.id }, data: { deactivatedAt: new Date() } });
    const res = await me.GET(pluginRequest(key, '/me'), routeContext({}));
    expect(res.status).toBe(401);
  });

  it('accepts a dev-fallback user\'s key only while the dev fallback is allowed', async () => {
    await prisma.user.create({ data: { id: DEV_FALLBACK_USER_ID, name: 'Dev (no login yet)', role: 'admin' } });
    const { plaintextKey } = generateApiKey();
    await prisma.apiKey.create({ data: { userId: DEV_FALLBACK_USER_ID, name: 'dev key', keyHash: hashApiKey(plaintextKey) } });

    // Flag off (the unit harness default): the key is dead, e.g. under `next start`.
    expect((await me.GET(pluginRequest(plaintextKey, '/me'), routeContext({}))).status).toBe(401);

    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('ALLOW_DEV_AUTH_FALLBACK', '1');
    try {
      expect((await me.GET(pluginRequest(plaintextKey, '/me'), routeContext({}))).status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a key without editor on the project with 403, and lets an admin through', async () => {
    const reviewer = await createPluginActor('reviewer');
    const admin = await createPluginActor('admin');
    const project = await createTestProject({ grantExisting: false });
    await grantProject(reviewer.user.id, project.id, ['reviewer']);

    const refused = await screens.GET(pluginRequest(reviewer.key, `/projects/${project.id}/screens`), routeContext({ projectId: project.id }));
    expect(refused.status).toBe(403);
    expect(refused.headers.get('access-control-allow-origin')).toBe('*');
    expect((await screens.GET(pluginRequest(admin.key, `/projects/${project.id}/screens`), routeContext({ projectId: project.id }))).status).toBe(200);
  });

  it('answers the CORS preflight without auth', async () => {
    const res = me.OPTIONS();

    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-headers')).toContain('Authorization');
  });

  it('records usage on the plugin_api surface with the HTTP outcome', async () => {
    const { user, key } = await createPluginActor('editor');

    await me.GET(pluginRequest(key, '/me'), routeContext({}));
    await me.GET(pluginRequest(null, '/me'), routeContext({}));

    const events = await prisma.usageEvent.findMany({ where: { surface: 'plugin_api' }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => [e.name, e.outcome, e.actorId])).toEqual([
      ['plugin_me', 'ok', user.id],
      ['plugin_me', 'business', null],
    ]);
  });
});

describe('plugin API read endpoints', () => {
  it('lists projects and a project\'s screens with their codes', async () => {
    const { key } = await createPluginActor('editor');
    const project = await createTestProject({ name: 'Sample App' });
    const screen = await createTestScreen(project.id, { screenId: 'Ad_L_001', name: 'Login', status: 'approved' });

    const projectRes = await projects.GET(pluginRequest(key, '/projects'), routeContext({}));
    const screenRes = await screens.GET(pluginRequest(key, `/projects/${project.id}/screens`), routeContext({ projectId: project.id }));

    expect(await projectRes.json()).toEqual({ projects: [{ id: project.id, name: 'Sample App' }] });
    expect(await screenRes.json()).toEqual({ screens: [{ id: screen.id, code: 'Ad_L_001', name: 'Login', status: 'approved' }] });
  });

  it('answers an unknown project with 404 not_found', async () => {
    const { key } = await createPluginActor('editor');

    const res = await screens.GET(pluginRequest(key, '/projects/nope/screens'), routeContext({ projectId: 'nope' }));

    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('not_found');
  });
});
