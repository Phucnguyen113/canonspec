import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => sessionRef.current,
}));

const background = await import('@/app/api/screens/[screenId]/designs/[designId]/background/route');
const projectExport = await import('@/app/[locale]/projects/[projectId]/export/download/route');
const screenExport = await import('@/app/[locale]/projects/[projectId]/screens/[screenId]/export/download/route');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

const ctx = <P,>(params: P) => ({ params: Promise.resolve(params) });

async function world() {
  const project = await f.createTestProject({ grantExisting: false });
  const screen = await f.createTestScreen(project.id);
  const design = await f.createTestDesign(screen.id);
  const outsider = await f.createTestUser({ grantExisting: false });
  return { project, screen, design, outsider };
}

describe('URL-only routes under project access', () => {
  beforeEach(resetUnitTestDb);

  it('background image of an ungranted project is 404, same as an unknown design', async () => {
    const w = await world();
    sessionRef.current = f.actorFor(w.outsider);
    const denied = await background.GET(new Request('http://x/bg'), ctx({ screenId: w.screen.id, designId: w.design.id }));
    const unknown = await background.GET(new Request('http://x/bg'), ctx({ screenId: w.screen.id, designId: 'nope' }));
    expect(denied.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await denied.text()).toBe(await unknown.text());
  });

  it('project and screen export downloads of an ungranted project are 404', async () => {
    const w = await world();
    sessionRef.current = f.actorFor(w.outsider);
    const p = await projectExport.GET(new Request('http://x/dl'), ctx({ locale: 'en', projectId: w.project.id }));
    const s = await screenExport.GET(new Request('http://x/dl'), ctx({ locale: 'en', projectId: w.project.id, screenId: w.screen.id }));
    expect(p.status).toBe(404);
    expect(s.status).toBe(404);
  });

  it('signed out is still 401', async () => {
    const w = await world();
    sessionRef.current = null;
    expect((await background.GET(new Request('http://x/bg'), ctx({ screenId: w.screen.id, designId: w.design.id }))).status).toBe(401);
  });
});
