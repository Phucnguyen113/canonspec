import { describe, expect, it } from 'vitest';
import { buildPickTargets, type PickableItem } from '../pick-targets';
import type { RankableCandidate } from '../rank-candidates';

const POINT = { x: 0.5, y: 0.5 };

function candidate(overrides: Partial<RankableCandidate> & { figmaNodeId: string }): RankableCandidate {
  return {
    figmaName: overrides.figmaNodeId,
    itemType: 'Other',
    bbox: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 },
    ...overrides,
  };
}

function item(overrides: Partial<PickableItem> & { id: string }): PickableItem {
  return {
    bbox: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 },
    ...overrides,
  };
}

describe('buildPickTargets', () => {
  it('returns an empty list when nothing is hit at the point', () => {
    const targets = buildPickTargets({ point: POINT, items: [], candidates: [] });
    expect(targets).toEqual([]);
  });

  it('ranks unclaimed candidates the same way rankCandidates would (only-candidates case)', () => {
    const small = candidate({ figmaNodeId: 'small', figmaComponentId: 'comp:1', bbox: { x: 0.45, y: 0.45, w: 0.05, h: 0.05 } });
    const big = candidate({ figmaNodeId: 'big', bbox: { x: 0, y: 0, w: 1, h: 1 } });
    const targets = buildPickTargets({ point: POINT, items: [], candidates: [big, small] });
    expect(targets).toEqual([
      { kind: 'candidate', figmaNodeId: 'small' },
      { kind: 'candidate', figmaNodeId: 'big' },
    ]);
  });

  it('surfaces a covering saved item alongside the smaller candidates nested inside it', () => {
    const container = item({ id: 'container-item', bbox: { x: 0, y: 0, w: 1, h: 1 } });
    const inner = candidate({ figmaNodeId: 'inner-candidate', figmaComponentId: 'comp:1', bbox: { x: 0.45, y: 0.45, w: 0.05, h: 0.05 } });
    const targets = buildPickTargets({ point: POINT, items: [container], candidates: [inner] });

    expect(targets).toHaveLength(2);
    expect(targets).toContainEqual({ kind: 'item', id: 'container-item' });
    expect(targets).toContainEqual({ kind: 'candidate', figmaNodeId: 'inner-candidate' });
    // The smaller, tighter-fitting candidate still ranks above the whole-screen container.
    expect(targets[0]).toEqual({ kind: 'candidate', figmaNodeId: 'inner-candidate' });
  });

  it('dedupes a candidate already claimed by a saved item into that item, not a duplicate create', () => {
    const claimed = item({ id: 'claimed-item', figmaNodeId: 'figma-1' });
    const sameNode = candidate({ figmaNodeId: 'figma-1' });
    const targets = buildPickTargets({ point: POINT, items: [claimed], candidates: [sameNode] });

    expect(targets).toEqual([{ kind: 'item', id: 'claimed-item' }]);
  });

  it('signals the fast path: exactly one saved item hit, zero unclaimed candidates', () => {
    const solo = item({ id: 'solo-item' });
    const targets = buildPickTargets({ point: POINT, items: [solo], candidates: [] });

    expect(targets).toHaveLength(1);
    expect(targets[0]).toEqual({ kind: 'item', id: 'solo-item' });
  });

  it('ranks the smallest of several overlapping saved items first', () => {
    const outer = item({ id: 'outer-item', bbox: { x: 0, y: 0, w: 1, h: 1 } });
    const inner = item({ id: 'inner-item', bbox: { x: 0.45, y: 0.45, w: 0.05, h: 0.05 } });
    const targets = buildPickTargets({ point: POINT, items: [outer, inner], candidates: [] });

    expect(targets).toEqual([
      { kind: 'item', id: 'inner-item' },
      { kind: 'item', id: 'outer-item' },
    ]);
  });

  it('does not duplicate a target that is hit by both its own bbox and a claimed candidate at the same point', () => {
    const claimed = item({ id: 'claimed-item', figmaNodeId: 'figma-1', bbox: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
    const sameNode = candidate({ figmaNodeId: 'figma-1', bbox: { x: 0.4, y: 0.4, w: 0.2, h: 0.2 } });
    const targets = buildPickTargets({ point: POINT, items: [claimed], candidates: [sameNode] });

    expect(targets).toHaveLength(1);
  });
});
