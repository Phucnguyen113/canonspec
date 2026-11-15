// Agent confirmation of anchors (2026-11-14-agent-confirmed-anchors): confirm with a note,
// acknowledge, and conversion to 'human' on approval.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const { prisma } = await import('@/lib/prisma');
const { bulkConfirmAnchorsCore, confirmAnchorsByAgentCore, acknowledgeAgentAnchorsCore } = await import('@/lib/spec-write/spec-items-core');
const { transitionScreenStatusCore } = await import('@/lib/spec-write/review-core');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

const BBOX = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };

beforeEach(async () => {
  await resetUnitTestDb();
});

async function setup(screenStatus = 'draft') {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: screenStatus });
  const design = await createTestDesign(screen.id);
  return { user, project, screen, design, actor: actorFor(user) };
}

const suggested = (screenId: string, designId: string, badgeNumber: number) =>
  createTestNode(screenId, { designId, bbox: BBOX, anchorStatus: 'suggested', badgeNumber });
const agentConfirmed = async (screenId: string, designId: string, badgeNumber: number) => {
  const node = await createTestNode(screenId, { designId, bbox: BBOX, anchorStatus: 'confirmed', badgeNumber });
  return prisma.node.update({ where: { id: node.id }, data: { anchorConfirmedVia: 'agent', anchorReviewNote: 'looks right' } });
};
const reload = (id: string) => prisma.node.findUniqueOrThrow({ where: { id } });

describe('confirmAnchorsByAgentCore', () => {
  it('confirms suggested anchors with the note', async () => {
    const { screen, design, actor } = await setup();
    const a = await suggested(screen.id, design.id, 1);
    const b = await suggested(screen.id, design.id, 2);
    const result = await confirmAnchorsByAgentCore(actor, screen.id, [a.id, b.id], 'round 1 clean');
    expect(result.success).toBe(true);
    for (const id of [a.id, b.id]) {
      expect(await reload(id)).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'agent', anchorReviewNote: 'round 1 clean' });
    }
  });

  it('trims the note and rejects an empty one', async () => {
    const { screen, design, actor } = await setup();
    const a = await suggested(screen.id, design.id, 1);
    const blank = await confirmAnchorsByAgentCore(actor, screen.id, [a.id], '   ');
    expect(blank.success).toBe(false);
    expect(await reload(a.id)).toMatchObject({ anchorStatus: 'suggested', anchorConfirmedVia: null, anchorReviewNote: null });
    const ok = await confirmAnchorsByAgentCore(actor, screen.id, [a.id], '  checked  ');
    expect(ok.success).toBe(true);
    expect((await reload(a.id)).anchorReviewNote).toBe('checked');
  });

  it('refuses a non-draft screen', async () => {
    const { screen, design, actor } = await setup('review');
    const a = await suggested(screen.id, design.id, 1);
    const result = await confirmAnchorsByAgentCore(actor, screen.id, [a.id], 'note');
    expect(result).toEqual({ success: false, error: 'Only a draft screen can have anchors confirmed by an agent.' });
    expect((await reload(a.id)).anchorStatus).toBe('suggested');
  });

  it('refuses when the project flag is off', async () => {
    const { project, screen, design, actor } = await setup();
    await prisma.project.update({ where: { id: project.id }, data: { allowAgentAnchorConfirm: false } });
    const a = await suggested(screen.id, design.id, 1);
    const result = await confirmAnchorsByAgentCore(actor, screen.id, [a.id], 'note');
    expect(result).toEqual({ success: false, error: 'This project only lets people confirm anchors.' });
    expect((await reload(a.id)).anchorStatus).toBe('suggested');
  });

  it('refuses an excluded node when requireIncluded', async () => {
    const { screen, design, actor } = await setup();
    const a = await suggested(screen.id, design.id, 1);
    await prisma.node.update({ where: { id: a.id }, data: { include: false } });
    const refused = await confirmAnchorsByAgentCore(actor, screen.id, [a.id], 'note', { requireIncluded: true });
    expect(refused.success).toBe(false);
    if (!refused.success) expect(refused.error).toContain('excluded from the spec');
    expect((await reload(a.id)).anchorStatus).toBe('suggested');
    // The UI/curation posture (no opt-in) is unchanged.
    expect((await confirmAnchorsByAgentCore(actor, screen.id, [a.id], 'note')).success).toBe(true);
  });

  it('refuses the whole batch when one node is not suggested', async () => {
    const { screen, design, actor } = await setup();
    const a = await suggested(screen.id, design.id, 1);
    const b = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed', badgeNumber: 2 });
    const result = await confirmAnchorsByAgentCore(actor, screen.id, [a.id, b.id], 'note');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error).toContain(b.id);
    expect((await reload(a.id)).anchorStatus).toBe('suggested');
  });

  it('refuses a stale fingerprint', async () => {
    const { screen, design, actor } = await setup();
    const a = await suggested(screen.id, design.id, 1);
    const result = await confirmAnchorsByAgentCore(actor, screen.id, [a.id], 'note', { expectedFingerprint: 'aaaaaaaaaaaaaaaa' });
    expect(result).toEqual({ success: false, error: expect.stringContaining('stale_fingerprint') });
    expect((await reload(a.id)).anchorStatus).toBe('suggested');
  });
});

describe('human paths around agent-confirmed anchors', () => {
  it('bulk human confirm leaves agent-confirmed rows alone', async () => {
    const { screen, design, actor } = await setup();
    const agent = await agentConfirmed(screen.id, design.id, 1);
    const sug = await suggested(screen.id, design.id, 2);
    const result = await bulkConfirmAnchorsCore(actor, screen.id, [agent.id, sug.id]);
    expect(result.success).toBe(true);
    expect(await reload(agent.id)).toMatchObject({ anchorConfirmedVia: 'agent', anchorReviewNote: 'looks right' });
    expect(await reload(sug.id)).toMatchObject({ anchorConfirmedVia: 'human' });
  });

  it('acknowledge turns agent into human and keeps the note', async () => {
    const { screen, design, actor } = await setup();
    const agent = await agentConfirmed(screen.id, design.id, 1);
    const result = await acknowledgeAgentAnchorsCore(actor, screen.id, [agent.id]);
    expect(result.success).toBe(true);
    expect(await reload(agent.id)).toMatchObject({ anchorStatus: 'confirmed', anchorConfirmedVia: 'human', anchorReviewNote: 'looks right' });
  });

  it('acknowledge skips human rows', async () => {
    const { screen, design, actor } = await setup();
    const human = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed', badgeNumber: 1 });
    await prisma.node.update({ where: { id: human.id }, data: { anchorConfirmedVia: 'human' } });
    const result = await acknowledgeAgentAnchorsCore(actor, screen.id, [human.id]);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual([]);
    expect(await reload(human.id)).toMatchObject({ anchorConfirmedVia: 'human', anchorReviewNote: null });
  });

  it('approval converts agent-confirmed anchors to human', async () => {
    const { screen, design } = await setup('review');
    const reviewer = await createTestUser({ role: 'reviewer' });
    const agent = await agentConfirmed(screen.id, design.id, 1);
    // The fixture design has no image file: approve cannot record its baseline and says so.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await transitionScreenStatusCore(actorFor(reviewer), screen.id, 'approve', undefined);
    const logged = error.mock.calls.map((call) => call[0]);
    error.mockRestore();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[design-history\] no baseline for design .*: its image cannot be read$/);
    expect(result.success).toBe(true);
    expect(await reload(agent.id)).toMatchObject({ anchorConfirmedVia: 'human', anchorReviewNote: 'looks right' });
  });
});
