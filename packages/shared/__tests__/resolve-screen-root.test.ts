import { describe, expect, it } from 'vitest';
import type { FigmaNode } from '../extract';
import { ancestorsOf, isScreenRootType, pickEnclosingRoot } from '../resolve-screen-root';

function node(id: string, type: string, children?: FigmaNode[]): FigmaNode {
  return { id, name: id, type, children };
}

// The real shape that motivated the INSTANCE fallback: a sample project's modals live as
// DOCUMENT > CANVAS > SECTION > SECTION > INSTANCE, with no FRAME anywhere above them
// (verified live against node 27741:127061, "Modal Dialog/ Type").
function sectionHostedModalTree(): FigmaNode {
  return node('0:0', 'DOCUMENT', [
    node('canvas', 'CANVAS', [
      node('section-outer', 'SECTION', [
        node('section-modal', 'SECTION', [
          node('modal', 'INSTANCE', [node('title', 'INSTANCE'), node('body', 'FRAME')]),
        ]),
      ]),
    ]),
  ]);
}

describe('isScreenRootType', () => {
  it('accepts the frame-like types and nothing else', () => {
    expect(isScreenRootType('FRAME')).toBe(true);
    expect(isScreenRootType('INSTANCE')).toBe(true);
    expect(isScreenRootType('COMPONENT')).toBe(true);
    expect(isScreenRootType('SECTION')).toBe(false);
    expect(isScreenRootType('GROUP')).toBe(false);
    expect(isScreenRootType('TEXT')).toBe(false);
  });
});

describe('ancestorsOf', () => {
  it('returns the root-to-parent chain for a nested node', () => {
    const chain = ancestorsOf(sectionHostedModalTree(), 'modal');
    expect(chain?.map((a) => a.id)).toEqual(['0:0', 'canvas', 'section-outer', 'section-modal']);
  });

  it('returns an empty chain for the root itself and null for a missing id', () => {
    const tree = sectionHostedModalTree();
    expect(ancestorsOf(tree, '0:0')).toEqual([]);
    expect(ancestorsOf(tree, 'nope')).toBeNull();
  });
});

describe('pickEnclosingRoot', () => {
  it('picks the nearest FRAME ancestor (pre-existing behavior, unchanged)', () => {
    const chain = [node('doc', 'DOCUMENT'), node('page', 'CANVAS'), node('screen', 'FRAME'), node('card', 'FRAME')];
    expect(pickEnclosingRoot(chain)?.id).toBe('card');
  });

  it('prefers a FRAME over a nearer INSTANCE, so links inside instances placed on a screen frame keep resolving to the frame', () => {
    const chain = [node('page', 'CANVAS'), node('screen', 'FRAME'), node('button', 'INSTANCE')];
    expect(pickEnclosingRoot(chain)?.id).toBe('screen');
  });

  it('falls back to the nearest INSTANCE when the chain has no FRAME (link copied on a layer inside a section-hosted modal)', () => {
    const chain = ancestorsOf(sectionHostedModalTree(), 'title')!;
    expect(pickEnclosingRoot(chain)?.id).toBe('modal');
  });

  it('returns null when nothing in the chain is frame-like (the caller then accepts a frame-like requested node as-is)', () => {
    const chain = ancestorsOf(sectionHostedModalTree(), 'modal')!;
    expect(pickEnclosingRoot(chain)).toBeNull();
    expect(pickEnclosingRoot([])).toBeNull();
  });
});
