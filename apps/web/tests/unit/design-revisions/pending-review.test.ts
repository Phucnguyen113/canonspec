// pendingReviewCount (dry run): predicts each node's status after a replace / restore from the plan.
import { beforeEach, describe, expect, it } from 'vitest';

const { pendingReviewCount } = await import('@/lib/design-ingest/html/pending-review');
const { createTestDesign, createTestNode, createTestProject, createTestScreen } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

beforeEach(resetUnitTestDb);

const facts = { text: null, itemType: 'button' };

describe('pendingReviewCount dry run', () => {
  it('counts rematch, suggested upgrade, demote, stale and auto-anchor; skips confirmed upgrade and keep', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    const mk = (anchorStatus: string) => createTestNode(screen.id, { designId: design.id, anchorStatus });
    const [kept, confirmedUp, suggestedUp, rematched, demoted, staleNow, untouchedStale, auto] = await Promise.all(
      ['confirmed', 'confirmed', 'confirmed', 'stale', 'confirmed', 'confirmed', 'stale', 'none'].map(mk),
    );
    const result = {
      designs: [],
      reconcile: [
        {
          designId: design.id,
          kept: [kept.id],
          demoted: [{ nodeId: demoted.id, before: facts, after: facts }],
          stale: [staleNow.id],
          rematched: [rematched.id],
          upgraded: [
            { nodeId: confirmedUp.id, anchorStatus: 'confirmed' as const },
            { nodeId: suggestedUp.id, anchorStatus: 'suggested' as const },
          ],
        },
      ],
      anchoring: { anchored: [{ nodeId: auto.id, designId: design.id }], skipped: [] },
    };
    // rematched, suggestedUp, demoted, staleNow, untouchedStale (already stale, untouched), auto.
    expect(await pendingReviewCount(result as never, true)).toBe(6);
  });

  it('is 0 when everything stays confirmed', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { designId: design.id, anchorStatus: 'confirmed' });
    const result = { designs: [], reconcile: [{ designId: design.id, kept: [node.id], demoted: [], stale: [], rematched: [], upgraded: [] }], anchoring: { anchored: [], skipped: [] } };
    expect(await pendingReviewCount(result as never, true)).toBe(0);
  });
});
