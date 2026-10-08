import { describe, expect, it } from 'vitest';
import type { SpecNode } from '@screen-spec/shared';
import { hitTest, resolveHit } from '../hit-test';

function node(id: string, bbox: SpecNode['bbox'], zOrder = 0): SpecNode {
  return {
    id,
    bbox,
    designId: 'd1',
    zOrder,
    badge: 1,
    itemType: 'Other',
    name: { vi: id, en: id, ja: id },
  };
}

describe('hitTest', () => {
  it('returns nothing when the point misses every node', () => {
    const nodes = [node('a', { x: 0.1, y: 0.1, w: 0.1, h: 0.1 })];
    expect(hitTest(nodes, { x: 0.5, y: 0.5 })).toEqual([]);
  });

  it('is inclusive of bbox edges', () => {
    const nodes = [node('a', { x: 0.1, y: 0.1, w: 0.2, h: 0.2 })];
    expect(hitTest(nodes, { x: 0.1, y: 0.1 })).toHaveLength(1);
    expect(hitTest(nodes, { x: 0.3, y: 0.3 })).toHaveLength(1);
  });

  it('orders overlapping nodes smallest-area first (card contains field contains label)', () => {
    const card = node('card', { x: 0, y: 0, w: 1, h: 1 });
    const field = node('field', { x: 0.1, y: 0.1, w: 0.5, h: 0.2 });
    const label = node('label', { x: 0.1, y: 0.1, w: 0.1, h: 0.05 });
    const hits = hitTest([card, field, label], { x: 0.12, y: 0.12 });
    expect(hits.map((n) => n.id)).toEqual(['label', 'field', 'card']);
  });

  it('breaks exact-area ties with higher zOrder winning', () => {
    const back = node('back', { x: 0, y: 0, w: 0.5, h: 0.5 }, 1);
    const front = node('front', { x: 0, y: 0, w: 0.5, h: 0.5 }, 5);
    const hits = hitTest([back, front], { x: 0.1, y: 0.1 });
    expect(hits.map((n) => n.id)).toEqual(['front', 'back']);
  });
});

describe('resolveHit', () => {
  it('returns null and no cycle state when nothing was hit', () => {
    expect(resolveHit([], undefined)).toEqual({ node: null, cycle: undefined });
  });

  it('activates the topmost-smallest node on a fresh hit set', () => {
    const a = node('a', { x: 0, y: 0, w: 0.1, h: 0.1 });
    const b = node('b', { x: 0, y: 0, w: 0.5, h: 0.5 });
    const { node: activated, cycle } = resolveHit([a, b], undefined);
    expect(activated?.id).toBe('a');
    expect(cycle).toEqual({ key: 'a,b', index: 0 });
  });

  it('advances to the next node when the same overlapping set is clicked again', () => {
    const a = node('a', { x: 0, y: 0, w: 0.1, h: 0.1 });
    const b = node('b', { x: 0, y: 0, w: 0.5, h: 0.5 });
    const first = resolveHit([a, b], undefined);
    const second = resolveHit([a, b], first.cycle);
    expect(second.node?.id).toBe('b');
    const third = resolveHit([a, b], second.cycle);
    expect(third.node?.id).toBe('a'); // wraps back around
  });

  it('resets to index 0 when the hit set changes', () => {
    const a = node('a', { x: 0, y: 0, w: 0.1, h: 0.1 });
    const b = node('b', { x: 0, y: 0, w: 0.5, h: 0.5 });
    const c = node('c', { x: 0.6, y: 0.6, w: 0.1, h: 0.1 });
    const first = resolveHit([a, b], undefined);
    const cycledOnce = resolveHit([a, b], first.cycle);
    expect(cycledOnce.node?.id).toBe('b');
    const differentSpot = resolveHit([c], cycledOnce.cycle);
    expect(differentSpot.node?.id).toBe('c');
    expect(differentSpot.cycle).toEqual({ key: 'c', index: 0 });
  });
});
