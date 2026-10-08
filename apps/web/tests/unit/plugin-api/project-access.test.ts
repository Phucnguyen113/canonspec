import { beforeEach, describe, expect, it } from 'vitest';
import { createPluginActor, pluginRequest, routeContext } from '../support/plugin-api';

const projects = await import('@/app/api/plugin/projects/route');
const screens = await import('@/app/api/plugin/projects/[projectId]/screens/route');
const fileDesigns = await import('@/app/api/plugin/files/[fileKey]/designs/route');
const preview = await import('@/app/api/plugin/designs/preview/route');
const me = await import('@/app/api/plugin/me/route');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

describe('plugin API under per-project access', () => {
  beforeEach(resetUnitTestDb);

  it('lists only projects the key\'s user can edit', async () => {
    // The actor is created first: createTestUser grants its global role on projects that already exist.
    const { user, key } = await createPluginActor('editor');
    const editable = await f.createTestProject({ name: 'Mine', grantExisting: false });
    const viewOnly = await f.createTestProject({ name: 'Theirs', grantExisting: false });
    await f.createTestProject({ name: 'Hidden', grantExisting: false });
    await f.grantProject(user.id, editable.id, ['editor']);
    await f.grantProject(user.id, viewOnly.id, []);

    const res = await projects.GET(pluginRequest(key, '/projects'), routeContext({}));
    expect(await res.json()).toEqual({ projects: [{ id: editable.id, name: 'Mine' }] });
  });

  it('a view-only project is 403 forbidden; an ungranted one is 404 like an unknown id', async () => {
    const { user, key } = await createPluginActor('editor');
    const viewOnly = await f.createTestProject({ grantExisting: false });
    const hidden = await f.createTestProject({ grantExisting: false });
    await f.grantProject(user.id, viewOnly.id, []);

    const forbidden = await screens.GET(pluginRequest(key, `/projects/${viewOnly.id}/screens`), routeContext({ projectId: viewOnly.id }));
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error.message).toBe('You need the editor role on this project to sync designs.');
    const notFound = await screens.GET(pluginRequest(key, `/projects/${hidden.id}/screens`), routeContext({ projectId: hidden.id }));
    expect(notFound.status).toBe(404);
    const unknown = await fileDesigns.GET(pluginRequest(key, `/files/k/designs?projectId=${hidden.id}`), routeContext({ fileKey: 'k' }));
    expect(unknown.status).toBe(404);
  });

  it('preview on a design in an ungranted project is 404 before the tree is even parsed', async () => {
    const { key } = await createPluginActor('editor');
    const hidden = await f.createTestProject({ grantExisting: false });
    const screen = await f.createTestScreen(hidden.id);
    const design = await f.createTestDesign(screen.id);
    const res = await preview.POST(
      pluginRequest(key, '/designs/preview', { method: 'POST', body: JSON.stringify({ designId: design.id, tree: null }), headers: { 'content-type': 'application/json' } }),
      routeContext({}),
    );
    expect(res.status).toBe(404);
  });

  it('/me answers any valid key, whatever its roles', async () => {
    const { key } = await createPluginActor('reviewer');
    expect((await me.GET(pluginRequest(key, '/me'), routeContext({}))).status).toBe(200);
  });
});
