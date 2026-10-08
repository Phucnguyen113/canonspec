// Every Task 5 action, called by (a) a user with no grant on the project and (b) a viewer.
// (a) must look exactly like an unknown id; (b) must be refused as forbidden. The editor path
// is already covered by each action's own suite.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  },
  getOptionalSession: async () => sessionRef.current,
}));

const { ForbiddenError } = await import('@/lib/auth-guard');
const { NOT_FOUND_ERROR } = await import('@/lib/spec-write/errors');
const sections = await import('@/lib/actions/sections');
const specDetail = await import('@/lib/actions/spec-detail');
const items = await import('@/lib/actions/spec-items');
const revisions = await import('@/lib/actions/spec-revisions');
const designs = await import('@/lib/actions/designs');
const drift = await import('@/lib/actions/design-drift');
const resync = await import('@/lib/actions/design-resync');
const figma = await import('@/lib/actions/figma-import');
const excel = await import('@/lib/actions/excel-import');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

const FORBIDDEN = new ForbiddenError().message;

async function world() {
  const project = await f.createTestProject({ grantExisting: false });
  const screen = await f.createTestScreen(project.id);
  const design = await f.createTestDesign(screen.id);
  const node = await f.createTestNode(screen.id);
  const user = await f.createTestUser({ grantExisting: false });
  const revision = await prisma.specRevision.create({ data: { nodeId: node.id, actorId: user.id, data: {} } });
  return { project, screen, design, node, user, revision };
}

type W = Awaited<ReturnType<typeof world>>;

/** Each case returns the error text the caller would see (or null on success). */
const CASES: Array<[string, (w: W) => Promise<string | null>]> = [
  ['createSection', async (w) => err(await sections.createSection(w.screen.id, { code: 'S9', name: f.loc('S') }))],
  ['saveSpecDetail', async (w) => err(await specDetail.saveSpecDetail(w.node.id, { status: 'draft' } as never))],
  ['createSpecItem', async (w) => err(await items.createSpecItem(w.screen.id, { itemName: f.loc('X'), itemType: 'Text' } as never))],
  ['deleteSpecItem', async (w) => err(await items.deleteSpecItem(w.node.id))],
  ['confirmAnchor', async (w) => err(await items.confirmAnchor(w.node.id))],
  ['bulkConfirmAnchors', async (w) => err(await items.bulkConfirmAnchors(w.screen.id, [w.node.id]))],
  ['bulkSetSpecItemStatus', async (w) => err(await items.bulkSetSpecItemStatus(w.screen.id, [w.node.id], 'review'))],
  ['reAnchorSpecItem', async (w) => err(await items.reAnchorSpecItem(w.node.id, { bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, designId: w.design.id }))],
  ['unanchorSpecItem', async (w) => err(await items.unanchorSpecItem(w.node.id))],
  ['setSpecScope', async (w) => err(await items.setSpecScope(w.screen.id, [w.node.id], 'screen'))],
  ['restoreSpecRevision', async (w) => err(await revisions.restoreSpecRevision(w.node.id, w.revision.id))],
  ['deleteDesign', async (w) => err(await designs.deleteDesign(w.design.id))],
  ['updateDesignLabel', async (w) => err(await designs.updateDesignLabel(w.design.id, 'x'))],
  ['moveDesign', async (w) => err(await designs.moveDesign(w.design.id, 'up'))],
  ['checkDesignDrift', async (w) => statusErr(await drift.checkDesignDrift(w.design.id))],
  ['resyncDesign', async (w) => statusErr(await resync.resyncDesign(w.design.id))],
  ['importFigmaFrame', async (w) => statusErr(await figma.importFigmaFrame(w.screen.id, { status: 'idle' } as never, form({ figmaUrl: 'https://www.figma.com/design/abc/x?node-id=1-2' })))],
  ['importExcelMatrix', async (w) => err(await excel.importExcelMatrix(w.screen.id, null, [['a']]))],
];

function err(result: { success: boolean; error?: string }): string | null {
  return result.success ? null : (result.error ?? '');
}
function statusErr(result: { status: string; message?: string }): string | null {
  return result.status === 'error' ? (result.message ?? '') : null;
}
function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
}

describe('spec item / design / import actions enforce project access', () => {
  beforeEach(resetUnitTestDb);

  it.each(CASES)('%s: no grant looks exactly like an unknown id', async (_name, call) => {
    const w = await world();
    sessionRef.current = f.actorFor(w.user);
    expect(await call(w)).toBe(NOT_FOUND_ERROR);
  });

  it.each(CASES)('%s: a viewer is forbidden', async (_name, call) => {
    const w = await world();
    await f.grantProject(w.user.id, w.project.id, []);
    sessionRef.current = f.actorFor(w.user);
    expect(await call(w)).toBe(FORBIDDEN);
  });

  it('listSpecRevisions: a viewer may read history, an outsider may not', async () => {
    const w = await world();
    sessionRef.current = f.actorFor(w.user);
    expect(err(await revisions.listSpecRevisions(w.node.id))).toBe(NOT_FOUND_ERROR);
    await f.grantProject(w.user.id, w.project.id, []);
    expect(err(await revisions.listSpecRevisions(w.node.id))).toBeNull();
  });

  it('a design from another project cannot be smuggled into an authorized screen', async () => {
    const w = await world();
    const other = await world();
    await f.grantProject(w.user.id, w.project.id, ['editor']);
    sessionRef.current = f.actorFor(w.user);
    const result = await items.reAnchorSpecItem(w.node.id, { bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, designId: other.design.id });
    expect(result).toEqual({ success: false, error: 'That design does not belong to this screen.' });
  });
});
