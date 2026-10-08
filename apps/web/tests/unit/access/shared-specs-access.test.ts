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
const shared = await import('@/lib/actions/shared-specs');
const refs = await import('@/lib/actions/spec-refs');
const settings = await import('@/lib/actions/project-settings');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

const FORBIDDEN = new ForbiddenError().message;

async function world() {
  const project = await f.createTestProject({ grantExisting: false });
  const screen = await f.createTestScreen(project.id);
  const node = await f.createTestNode(screen.id);
  await f.createTestSpec(node.id);
  const sharedSpec = await prisma.sharedSpec.create({ data: { projectId: project.id, code: 'CS-01', name: 'Rule', logic: f.loc('x') as unknown as object } });
  const user = await f.createTestUser({ grantExisting: false });
  return { project, screen, node, sharedSpec, user };
}
type W = Awaited<ReturnType<typeof world>>;
const err = (r: { success: boolean; error?: string }) => (r.success ? null : (r.error ?? ''));

const WRITES: Array<[string, (w: W) => Promise<string | null>]> = [
  ['createSharedSpec', async (w) => err(await shared.createSharedSpec(w.project.id, 'N', f.loc('x')))],
  ['updateSharedSpec', async (w) => err(await shared.updateSharedSpec(w.sharedSpec.id, { name: 'N2' }))],
  ['linkSpecToShared', async (w) => err(await shared.linkSpecToShared(w.node.id, w.sharedSpec.id))],
  ['unlinkSpec', async (w) => err(await shared.unlinkSpec(w.node.id))],
  ['deleteSharedSpec', async (w) => err(await shared.deleteSharedSpec(w.sharedSpec.id))],
  ['unlinkAllConsumers', async (w) => err(await shared.unlinkAllConsumers(w.sharedSpec.id))],
  ['createSharedSpecFromGroup', async (w) => err(await shared.createSharedSpecFromGroup(w.project.id, 'N', f.loc('x'), [w.node.id]))],
  ['linkManyToShared', async (w) => err(await shared.linkManyToShared(w.project.id, w.sharedSpec.id, [w.node.id]))],
];
const READS: Array<[string, (w: W) => Promise<string | null>]> = [
  ['listSharedSpecs', async (w) => err(await shared.listSharedSpecs(w.project.id))],
  ['getSharedSpecConsumers', async (w) => err(await shared.getSharedSpecConsumers(w.sharedSpec.id))],
  ['findSharedSpecDuplicates', async (w) => err(await shared.findSharedSpecDuplicates(w.project.id))],
  ['searchRefTargets', async (w) => err(await refs.searchRefTargets(w.project.id, 'x', 'vi'))],
];

describe('shared spec and ref actions enforce project access', () => {
  beforeEach(resetUnitTestDb);

  it.each([...WRITES, ...READS])('%s: no grant looks exactly like an unknown id', async (_n, call) => {
    const w = await world();
    sessionRef.current = f.actorFor(w.user);
    expect(await call(w)).toBe(NOT_FOUND_ERROR);
  });

  it.each(WRITES)('%s: a viewer is forbidden', async (_n, call) => {
    const w = await world();
    await f.grantProject(w.user.id, w.project.id, []);
    sessionRef.current = f.actorFor(w.user);
    expect(await call(w)).toBe(FORBIDDEN);
  });

  it.each(READS)('%s: a viewer may read', async (_n, call) => {
    const w = await world();
    await f.grantProject(w.user.id, w.project.id, []);
    sessionRef.current = f.actorFor(w.user);
    expect(await call(w)).toBeNull();
  });

  it('ref backlinks of an ungranted project answer like an unknown key: an empty list', async () => {
    const w = await world();
    sessionRef.current = f.actorFor(w.user);
    expect(await refs.getRefBacklinks(`node:${w.node.id}`, 'vi')).toEqual({ success: true, data: [] });
    expect(await refs.getIncomingRefs([`node:${w.node.id}`], 'vi')).toEqual({ success: true, data: [] });
  });

  it('ref actions check the session before any lookup: a real and an unknown key fail alike', async () => {
    const w = await world();
    sessionRef.current = null;
    for (const key of [`node:${w.node.id}`, 'node:does-not-exist'] as const) {
      await expect(refs.getRefBacklinks(key, 'vi')).rejects.toThrow('test session not set');
      await expect(refs.getIncomingRefs([key], 'vi')).rejects.toThrow('test session not set');
    }
  });

  it('linkManyToShared answers a foreign node id exactly like a missing one', async () => {
    const w = await world();
    const other = await world();
    await f.grantProject(w.user.id, w.project.id, ['editor']);
    sessionRef.current = f.actorFor(w.user);
    const foreign = await shared.linkManyToShared(w.project.id, w.sharedSpec.id, [other.node.id]);
    const missing = await shared.linkManyToShared(w.project.id, w.sharedSpec.id, ['does-not-exist']);
    expect(foreign).toEqual({ success: false, error: 'One or more items were not found' });
    expect(foreign).toEqual(missing);
  });

  it('a shared spec from an ungranted project reads as not found when linking, like a missing id', async () => {
    const w = await world();
    const other = await world();
    await f.grantProject(w.user.id, w.project.id, ['editor']);
    sessionRef.current = f.actorFor(w.user);
    const notFound = { success: false, error: 'Shared spec not found' };
    expect(await shared.linkSpecToShared(w.node.id, other.sharedSpec.id)).toEqual(notFound);
    expect(await shared.linkSpecToShared(w.node.id, 'does-not-exist')).toEqual(notFound);
    expect(await shared.linkManyToShared(w.project.id, other.sharedSpec.id, [w.node.id])).toEqual(notFound);
    expect(await shared.linkManyToShared(w.project.id, 'does-not-exist', [w.node.id])).toEqual(notFound);
  });

  it('a user granted on both projects still gets the cross-project message', async () => {
    const w = await world();
    const other = await world();
    await f.grantProject(w.user.id, w.project.id, ['editor']);
    await f.grantProject(w.user.id, other.project.id, []);
    sessionRef.current = f.actorFor(w.user);
    expect(await shared.linkSpecToShared(w.node.id, other.sharedSpec.id)).toEqual({ success: false, error: 'That shared spec belongs to a different project.' });
  });

  it('project settings need maintainer: an editor is forbidden, a maintainer passes', async () => {
    const w = await world();
    await f.grantProject(w.user.id, w.project.id, ['editor']);
    sessionRef.current = f.actorFor(w.user);
    expect(err(await settings.previewPrimaryLanguageChange(w.project.id, 'en'))).toBe(FORBIDDEN);
    await f.grantProject(w.user.id, w.project.id, ['maintainer']);
    expect(err(await settings.previewPrimaryLanguageChange(w.project.id, 'en'))).toBeNull();
  });
});
