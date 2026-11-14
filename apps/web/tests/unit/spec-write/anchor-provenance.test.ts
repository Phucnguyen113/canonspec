// Every existing anchor write keeps anchorConfirmedVia / anchorReviewNote consistent
// (2026-11-14-agent-confirmed-anchors): a person's confirmation says 'human', and any write that
// leaves 'confirmed' clears both columns.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/i18n/navigation', () => ({ redirect: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireRole: async () => actorRef.current,
  requireSession: async () => actorRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const {
  bulkConfirmAnchorsCore,
  confirmAnchorCore,
  createSpecItemCore,
  reAnchorSpecItemCore,
  setSpecScopeCore,
  unanchorSpecItemCore,
} = await import('@/lib/spec-write/spec-items-core');
const { deleteDesign } = await import('@/lib/actions/designs');
const { createDesignFromFrame, prepareFrame, resyncDesignFromFrame } = await import('@/lib/design-ingest');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser, loc } = await import('../support/fixtures');
const { FIGMA_FILE_KEY, loginFrame } = await import('../support/figma-fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

const BBOX = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
const AGENT_CONFIRMED = { anchorStatus: 'confirmed', anchorConfirmedVia: 'agent', anchorReviewNote: 'looks right' };
const CLEARED = { anchorConfirmedVia: null, anchorReviewNote: null };

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-prov-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
beforeEach(async () => {
  await resetUnitTestDb();
});

async function setup() {
  const user = await createTestUser({ role: 'editor' });
  actorRef.current = actorFor(user);
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await createTestDesign(screen.id);
  return { user, project, screen, design, actor: actorFor(user) };
}

async function agentConfirmedNode(screenId: string, designId: string, badgeNumber = 1) {
  const node = await createTestNode(screenId, { designId, bbox: BBOX, anchorStatus: 'confirmed', badgeNumber });
  return prisma.node.update({ where: { id: node.id }, data: AGENT_CONFIRMED });
}

const reload = (id: string) => prisma.node.findUniqueOrThrow({ where: { id } });

describe('anchor provenance', () => {
  it('a fresh project allows agent anchor confirmation by default', async () => {
    const project = await createTestProject();
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).allowAgentAnchorConfirm).toBe(true);
  });

  it('click-created anchor is human-confirmed', async () => {
    const { screen, design, actor } = await setup();
    const result = await createSpecItemCore(actor, screen.id, { itemName: loc('x'), itemType: 'Text', bbox: BBOX, designId: design.id });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await reload(result.data.node.id)).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'human', anchorReviewNote: null });
  });

  it('agent re-anchor lands suggested with no provenance', async () => {
    const { screen, design, actor } = await setup();
    const node = await agentConfirmedNode(screen.id, design.id);
    const result = await reAnchorSpecItemCore(actor, node.id, { bbox: BBOX, designId: design.id }, 'agent');
    expect(result.success).toBe(true);
    expect(await reload(node.id)).toMatchObject({ anchorStatus: 'suggested', ...CLEARED });
  });

  it('re-anchor by a person clears agent provenance', async () => {
    const { screen, design, actor } = await setup();
    const node = await agentConfirmedNode(screen.id, design.id);
    const result = await reAnchorSpecItemCore(actor, node.id, { bbox: BBOX, designId: design.id }, 'ui');
    expect(result.success).toBe(true);
    expect(await reload(node.id)).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'human', anchorReviewNote: null });
  });

  it('unanchor clears provenance', async () => {
    const { screen, design, actor } = await setup();
    const node = await agentConfirmedNode(screen.id, design.id);
    const result = await unanchorSpecItemCore(actor, node.id);
    expect(result.success).toBe(true);
    expect(await reload(node.id)).toMatchObject({ anchorStatus: 'none', ...CLEARED });
  });

  it('scope change to screen clears provenance', async () => {
    const { screen, design, actor } = await setup();
    const node = await agentConfirmedNode(screen.id, design.id);
    const result = await setSpecScopeCore(actor, screen.id, [node.id], 'screen');
    expect(result.success).toBe(true);
    expect(await reload(node.id)).toMatchObject({ anchorStatus: 'none', ...CLEARED });
  });

  it('human confirm sets human', async () => {
    const { screen, design, actor } = await setup();
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'suggested' });
    const result = await confirmAnchorCore(actor, node.id);
    expect(result.success).toBe(true);
    expect(await reload(node.id)).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'human', anchorReviewNote: null });
  });

  it('bulk confirm sets human only on the rows it promotes', async () => {
    const { screen, design, actor } = await setup();
    const suggested = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'suggested', badgeNumber: 1 });
    const agentOwned = await agentConfirmedNode(screen.id, design.id, 2);
    const result = await bulkConfirmAnchorsCore(actor, screen.id, [suggested.id, agentOwned.id]);
    expect(result.success).toBe(true);
    expect(await reload(suggested.id)).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'human', anchorReviewNote: null });
    expect(await reload(agentOwned.id)).toMatchObject(AGENT_CONFIRMED);
  });

  it('deleteDesign clears provenance', async () => {
    const { screen, design } = await setup();
    const node = await agentConfirmedNode(screen.id, design.id);
    const result = await deleteDesign(design.id);
    expect(result.success).toBe(true);
    expect(await reload(node.id)).toMatchObject({ anchorStatus: 'none', ...CLEARED });
  });

  it('resync stale and rematch clear provenance', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const prepared = prepareFrame(loginFrame());
    const { designId } = await createDesignFromFrame({
      actor: { userId: 'test-user', via: 'ui' as const },
      target: { kind: 'existing', screenId: screen.id },
      fileKey: FIGMA_FILE_KEY,
      prepared,
      image: Buffer.from('png'),
      label: '',
      hashes: null,
    });
    const alive = prepared.candidates[0].figmaNodeId;
    const toStale = await createTestNode(screen.id, { designId, bbox: BBOX, anchorStatus: 'confirmed', figmaNodeId: 'gone:1', badgeNumber: 1 });
    const toRematch = await createTestNode(screen.id, { designId, bbox: BBOX, anchorStatus: 'stale', figmaNodeId: alive, badgeNumber: 2 });
    await prisma.node.updateMany({ where: { id: { in: [toStale.id, toRematch.id] } }, data: { anchorConfirmedVia: 'agent', anchorReviewNote: 'n' } });

    await resyncDesignFromFrame({ actor: { userId: 'test-user', via: 'ui' as const }, designId, prepared, image: Buffer.from('png-2'), hashes: null });

    expect(await reload(toStale.id)).toMatchObject({ anchorStatus: 'stale', ...CLEARED });
    expect(await reload(toRematch.id)).toMatchObject({ anchorStatus: 'suggested', ...CLEARED });
  });
});
