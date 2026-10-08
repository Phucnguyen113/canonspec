import { describe, expect, it } from 'vitest';
import type { SpecNode } from '@screen-spec/shared';
import { countByDesign } from '../counts';

function node(id: string, designId: string): SpecNode {
  return {
    id,
    bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
    designId,
    zOrder: 0,
    badge: 1,
    itemType: 'Other',
    name: { vi: id, en: id, ja: id },
  };
}

describe('countByDesign', () => {
  it('returns an empty map for an empty node list', () => {
    expect(countByDesign([]).size).toBe(0);
  });

  it('counts every node of a single design', () => {
    const counts = countByDesign([node('a', 'd1'), node('b', 'd1'), node('c', 'd1')]);
    expect(counts.get('d1')).toBe(3);
  });

  it('keeps designs separate', () => {
    const counts = countByDesign([node('a', 'd1'), node('b', 'd2'), node('c', 'd1')]);
    expect(counts.get('d1')).toBe(2);
    expect(counts.get('d2')).toBe(1);
  });

  // The real bundles have designs carrying no items at all (a popup nobody has specced yet).
  // Those get no key, so callers have to read through `?? 0` -- pinned here because a caller
  // that forgets renders "undefined" on the tab instead of the "0" that tells the reader
  // there is genuinely nothing to check on that design.
  it('omits a design that has no nodes', () => {
    const counts = countByDesign([node('a', 'd1')]);
    expect(counts.has('d2')).toBe(false);
    expect(counts.get('d2') ?? 0).toBe(0);
  });
});
