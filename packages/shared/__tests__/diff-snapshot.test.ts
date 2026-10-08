import { describe, expect, it } from 'vitest';
import { diffSnapshot, MOVE_THRESHOLD, type DriftAnchoredItem, type DriftInput, type DriftPoolCandidate } from '../diff-snapshot';

function bbox(x: number, y: number, w = 0.1, h = 0.1) {
  return { x, y, w, h };
}

function poolCandidate(figmaNodeId: string, overrides: Partial<DriftPoolCandidate> = {}): DriftPoolCandidate {
  return { figmaNodeId, bbox: bbox(0.1, 0.1), textContent: null, itemType: 'Other', nestedInFigmaId: null, ...overrides };
}

function anchored(nodeId: string, figmaNodeId: string | null, overrides: Partial<DriftAnchoredItem> = {}): DriftAnchoredItem {
  return { nodeId, figmaNodeId, itemLabel: nodeId, bbox: bbox(0.1, 0.1), textContent: null, ...overrides };
}

const FRAME = { width: 1000, height: 2000 };

function baseInput(overrides: Partial<DriftInput> = {}): DriftInput {
  return {
    oldCandidates: [],
    newCandidates: [],
    oldFrame: FRAME,
    newFrame: FRAME,
    anchoredItems: [],
    ...overrides,
  };
}

describe('diffSnapshot', () => {
  it('reports everything empty/zero when pool and frame are unchanged', () => {
    const pool = [poolCandidate('a'), poolCandidate('b')];
    const anchoredItems = [anchored('n1', 'a'), anchored('n2', 'b')];

    const report = diffSnapshot(baseInput({ oldCandidates: pool, newCandidates: pool, anchoredItems }));

    expect(report.willGoStale).toEqual([]);
    expect(report.textChanged).toEqual([]);
    expect(report.moved).toEqual([]);
    expect(report.manualNeedsReview).toEqual([]);
    expect(report.unchangedCount).toBe(2);
    expect(report.newAreaCount).toBe(0);
    expect(report.frameResized).toBe(false);
  });

  it('flags willGoStale when an anchored candidate disappears from the pool', () => {
    const anchoredItems = [anchored('n1', 'a')];

    const report = diffSnapshot(
      baseInput({ oldCandidates: [poolCandidate('a')], newCandidates: [], anchoredItems }),
    );

    expect(report.willGoStale).toHaveLength(1);
    expect(report.willGoStale[0]).toMatchObject({ nodeId: 'n1', figmaNodeId: 'a' });
    expect(report.unchangedCount).toBe(0);
  });

  it('does not flag willGoStale for a removed candidate nothing is anchored to', () => {
    const report = diffSnapshot(
      baseInput({ oldCandidates: [poolCandidate('a')], newCandidates: [], anchoredItems: [] }),
    );

    expect(report.willGoStale).toEqual([]);
    expect(report.pool.removed).toBe(1);
  });

  it('flags textChanged with before/after when Node.textContent differs from the current candidate', () => {
    const anchoredItems = [anchored('n1', 'a', { textContent: 'old label' })];
    const newPool = [poolCandidate('a', { textContent: 'new label' })];

    const report = diffSnapshot(baseInput({ oldCandidates: newPool, newCandidates: newPool, anchoredItems }));

    expect(report.textChanged).toEqual([
      { nodeId: 'n1', figmaNodeId: 'a', itemLabel: 'n1', textBefore: 'old label', textAfter: 'new label' },
    ]);
  });

  it('flags moved when bbox delta exceeds the threshold', () => {
    const anchoredItems = [anchored('n1', 'a', { bbox: bbox(0.1, 0.1) })];
    const newPool = [poolCandidate('a', { bbox: bbox(0.15, 0.1) })];

    const report = diffSnapshot(baseInput({ oldCandidates: newPool, newCandidates: newPool, anchoredItems }));

    expect(report.moved).toHaveLength(1);
    expect(report.moved[0].maxDelta).toBeCloseTo(0.05, 5);
  });

  it('does not flag moved when bbox delta is under the threshold', () => {
    const anchoredItems = [anchored('n1', 'a', { bbox: bbox(0.1, 0.1) })];
    const newPool = [poolCandidate('a', { bbox: bbox(0.105, 0.1) })];

    const report = diffSnapshot(baseInput({ oldCandidates: newPool, newCandidates: newPool, anchoredItems }));

    expect(0.005).toBeLessThan(MOVE_THRESHOLD);
    expect(report.moved).toEqual([]);
    expect(report.unchangedCount).toBe(1);
  });

  it('counts a candidate that both changed text and moved once, under textChanged', () => {
    const anchoredItems = [anchored('n1', 'a', { textContent: 'old', bbox: bbox(0.1, 0.1) })];
    const newPool = [poolCandidate('a', { textContent: 'new', bbox: bbox(0.2, 0.1) })];

    const report = diffSnapshot(baseInput({ oldCandidates: newPool, newCandidates: newPool, anchoredItems }));

    expect(report.textChanged).toHaveLength(1);
    expect(report.moved).toEqual([]);
    expect(report.willGoStale.length + report.textChanged.length + report.moved.length + report.manualNeedsReview.length).toBe(1);
  });

  it('sends a hand-drawn bbox to manualNeedsReview only when the frame resized, and never a figma-anchored node', () => {
    const anchoredItems = [anchored('manual', null), anchored('figma', 'a')];
    const pool = [poolCandidate('a')];

    const report = diffSnapshot(
      baseInput({ oldCandidates: pool, newCandidates: pool, oldFrame: FRAME, newFrame: { width: 1000, height: 2200 }, anchoredItems }),
    );

    expect(report.frameResized).toBe(true);
    expect(report.manualNeedsReview).toEqual([{ nodeId: 'manual', figmaNodeId: null, itemLabel: 'manual' }]);
    expect(report.manualNeedsReview.some((f) => f.nodeId === 'figma')).toBe(false);
  });

  it('leaves manualNeedsReview empty when the frame did not resize', () => {
    const anchoredItems = [anchored('manual', null)];

    const report = diffSnapshot(baseInput({ anchoredItems }));

    expect(report.frameResized).toBe(false);
    expect(report.manualNeedsReview).toEqual([]);
    expect(report.unchangedCount).toBe(1);
  });

  it('keeps the group totals invariant on a fixture exercising all 5 outcomes at once', () => {
    const oldPool = [poolCandidate('stale'), poolCandidate('changed'), poolCandidate('moved'), poolCandidate('same')];
    const newPool = [
      poolCandidate('changed', { textContent: 'new text' }),
      poolCandidate('moved', { bbox: bbox(0.3, 0.1) }),
      poolCandidate('same'),
    ];
    const anchoredItems = [
      anchored('n-stale', 'stale'),
      anchored('n-changed', 'changed', { textContent: 'old text' }),
      anchored('n-moved', 'moved', { bbox: bbox(0.1, 0.1) }),
      anchored('n-same', 'same'),
      anchored('n-manual', null),
    ];

    const report = diffSnapshot(
      baseInput({ oldCandidates: oldPool, newCandidates: newPool, oldFrame: FRAME, newFrame: { width: 1000, height: 2500 }, anchoredItems }),
    );

    expect(report.willGoStale).toHaveLength(1);
    expect(report.textChanged).toHaveLength(1);
    expect(report.moved).toHaveLength(1);
    expect(report.manualNeedsReview).toHaveLength(1);
    expect(report.unchangedCount).toBe(1);
    const total =
      report.unchangedCount + report.willGoStale.length + report.textChanged.length + report.moved.length + report.manualNeedsReview.length;
    expect(total).toBe(anchoredItems.length);
  });

  it('counts a new top-level candidate toward newAreaCount but not one nested inside another', () => {
    const newPool = [poolCandidate('top', { nestedInFigmaId: null }), poolCandidate('nested', { nestedInFigmaId: 'top' })];

    const report = diffSnapshot(baseInput({ oldCandidates: [], newCandidates: newPool, anchoredItems: [] }));

    expect(report.newAreaCount).toBe(1);
    expect(report.pool.added).toBe(2);
  });

  it('counts a table-row addition (1 top-level row + 20 nested cells) as newAreaCount 1', () => {
    const row = poolCandidate('row', { nestedInFigmaId: null });
    const cells = Array.from({ length: 20 }, (_, i) => poolCandidate(`cell-${i}`, { nestedInFigmaId: 'row' }));

    const report = diffSnapshot(baseInput({ oldCandidates: [], newCandidates: [row, ...cells], anchoredItems: [] }));

    expect(report.newAreaCount).toBe(1);
    expect(report.pool.added).toBe(21);
  });

  it('processes an anchored item the same regardless of its anchor curation state (module has no anchorStatus filter)', () => {
    // DriftAnchoredItem carries no anchorStatus field by contract -- filtering "suggested" vs
    // "confirmed" is a P3 query-level decision (include both), not something this module can
    // or should special-case. Passing an item through is sufficient proof there is no hidden skip.
    const anchoredItems = [anchored('n1', 'a')];

    const report = diffSnapshot(
      baseInput({ oldCandidates: [poolCandidate('a')], newCandidates: [], anchoredItems }),
    );

    expect(report.willGoStale).toHaveLength(1);
  });
});
