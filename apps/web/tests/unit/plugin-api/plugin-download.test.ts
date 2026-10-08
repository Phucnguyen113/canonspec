// The built Figma plugin is offered from the app (Settings -> API keys): a signed-in user downloads
// apps/figma-plugin/dist as a zip, and /api/plugin/me tells a running plugin which build is current.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => session.current,
}));

const download = await import('@/app/api/figma-plugin/download/route');
const me = await import('@/app/api/plugin/me/route');
const { actorFor, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { createPluginActor, pluginRequest, routeContext } = await import('../support/plugin-api');

const INFO = { version: '1.2.0', buildId: '3f9a1c0b', builtAt: '2026-10-03T08:00:00.000Z' };
let dist: string;

async function writeDist(files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(dist, name), text);
}

const FULL_BUILD = {
  'manifest.json': '{"name":"Screen-spec"}',
  'code.js': 'main();',
  'ui.html': '<html></html>',
  'version.json': JSON.stringify(INFO),
};

beforeEach(async () => {
  await resetUnitTestDb();
  dist = await mkdtemp(path.join(os.tmpdir(), 'xfs-plugin-dist-'));
  vi.stubEnv('FIGMA_PLUGIN_DIST_DIR', dist);
  session.current = actorFor(await createTestUser());
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dist, { recursive: true, force: true });
});

describe('GET /api/figma-plugin/download', () => {
  it('answers 401 without a session', async () => {
    await writeDist(FULL_BUILD);
    session.current = null;

    expect((await download.GET()).status).toBe(401);
  });

  it('zips the built plugin into one folder, named after the build', async () => {
    await writeDist(FULL_BUILD);

    const res = await download.GET();

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="screen-spec-1.2.0-3f9a1c0b.zip"');
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual([
      'screen-spec/code.js',
      'screen-spec/manifest.json',
      'screen-spec/ui.html',
    ]);
    expect(strFromU8(files['screen-spec/code.js'])).toBe('main();');
  });

  it('answers 404 when the plugin is not built, or only partly', async () => {
    expect((await download.GET()).status).toBe(404);

    await writeDist(Object.fromEntries(Object.entries(FULL_BUILD).filter(([name]) => name !== 'ui.html')));
    const res = await download.GET();
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain(dist);
  });
});

describe('GET /api/plugin/me latestPlugin', () => {
  it('reports the build on the server', async () => {
    await writeDist(FULL_BUILD);
    const { key } = await createPluginActor('editor');

    const res = await me.GET(pluginRequest(key, '/me'), routeContext({}));

    expect((await res.json()).latestPlugin).toEqual(INFO);
  });

  it('is null when nothing is built or version.json is malformed', async () => {
    const { key } = await createPluginActor('editor');
    expect((await (await me.GET(pluginRequest(key, '/me'), routeContext({}))).json()).latestPlugin).toBeNull();

    await writeDist({ 'version.json': '{"version":1}' });
    expect((await (await me.GET(pluginRequest(key, '/me'), routeContext({}))).json()).latestPlugin).toBeNull();
  });
});
