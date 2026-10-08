import { describe, expect, it } from 'vitest';
import type { SpecNode } from '@screen-spec/shared';
import { tourIndex, tourStep } from '../tour';

function node(id: string, badge: number): SpecNode {
  return {
    id,
    bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
    designId: 'd1',
    zOrder: 0,
    badge,
    itemType: 'Other',
    name: { vi: id, en: id, ja: id },
  };
}

// Both modes pass their already-badge-sorted list, so the fixture is sorted too.
const nodes = [node('a', 1), node('b', 2), node('c', 3)];

describe('tourIndex', () => {
  it('finds the active node position', () => {
    expect(tourIndex(nodes, 'b')).toBe(1);
  });

  it('returns -1 when nothing is selected', () => {
    expect(tourIndex(nodes, null)).toBe(-1);
  });

  it('returns -1 for a node that is not in this design', () => {
    expect(tourIndex(nodes, 'somewhere-else')).toBe(-1);
  });
});

describe('tourStep', () => {
  it('steps forward from the middle', () => {
    expect(tourStep(nodes, 'b', 1)).toBe('c');
  });

  it('steps backward from the middle', () => {
    expect(tourStep(nodes, 'b', -1)).toBe('a');
  });

  // No wrap, in both directions: reaching the end of a design must be visible to the reader
  // rather than silently looping back to the start.
  it('has nowhere to go back from the first item', () => {
    expect(tourStep(nodes, 'a', -1)).toBeNull();
  });

  it('has nowhere to go forward from the last item', () => {
    expect(tourStep(nodes, 'c', 1)).toBeNull();
  });

  it('does not wrap forward from the last to the first', () => {
    expect(tourStep(nodes, 'c', 1)).not.toBe('a');
  });

  it('enters at the first item when nothing is selected and stepping forward', () => {
    expect(tourStep(nodes, null, 1)).toBe('a');
  });

  it('enters at the last item when nothing is selected and stepping backward', () => {
    expect(tourStep(nodes, null, -1)).toBe('c');
  });

  // Reachable in Table mode: its rows span every design, so the selected node can belong to
  // a design other than the one on the stage. Treated as "not in this tour", so the step
  // enters at the near end rather than returning null and dead-ending the buttons.
  it('enters at the near end when the active node belongs to another design', () => {
    expect(tourStep(nodes, 'somewhere-else', 1)).toBe('a');
    expect(tourStep(nodes, 'somewhere-else', -1)).toBe('c');
  });

  it('returns null for an empty node list', () => {
    expect(tourStep([], null, 1)).toBeNull();
    expect(tourStep([], 'a', -1)).toBeNull();
  });

  it('returns null from the only item in a single-node design', () => {
    const one = [node('solo', 1)];
    expect(tourStep(one, 'solo', 1)).toBeNull();
    expect(tourStep(one, 'solo', -1)).toBeNull();
  });
});
