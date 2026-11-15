import { describe, expect, it } from 'vitest';
import { DESIGN_IMAGE_SCALE, diffDesignRevisions, type RevisionPoolElement, type RevisionSide } from '../design-revision-diff';

function el(id: string, o: Partial<RevisionPoolElement> = {}): RevisionPoolElement {
  return {
    figmaNodeId: id,
    figmaName: id,
    itemType: 'text',
    textContent: 'Hello',
    contentSig: null,
    bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 },
    ...o,
  };
}
const side = (pool: RevisionPoolElement[], width = 1000, height = 1000): RevisionSide => ({ width, height, pool });

describe('diffDesignRevisions', () => {
  it('added', () => {
    const d = diffDesignRevisions(side([]), side([el('f1')]));
    expect(d.changes.map((c) => [c.figmaNodeId, c.kinds])).toEqual([['f1', ['added']]]);
    expect(d.counts).toEqual({ added: 1, removed: 0, textChanged: 0, typeChanged: 0, moved: 0 });
    expect(d.changes[0].before).toBeUndefined();
  });
  it('removed', () => {
    const d = diffDesignRevisions(side([el('f1')]), side([]));
    expect(d.changes.map((c) => c.kinds)).toEqual([['removed']]);
    expect(d.changes[0].after).toBeUndefined();
    expect(d.counts.removed).toBe(1);
  });
  it('textChanged via contentSig', () => {
    const d = diffDesignRevisions(
      side([el('html:node:a', { contentSig: 't:Hello' })]),
      side([el('html:node:a', { contentSig: 't:Bye' })]),
    );
    expect(d.changes[0].kinds).toEqual(['textChanged']);
  });
  it('textChanged via normalized textContent when a sig is missing', () => {
    const same = diffDesignRevisions(
      side([el('f1', { textContent: 'Hello  world', contentSig: 't:x' })]),
      side([el('f1', { textContent: ' Hello world ', contentSig: null })]),
    );
    expect(same.changes).toEqual([]);
    const diff = diffDesignRevisions(
      side([el('f1', { textContent: 'Hello', contentSig: null })]),
      side([el('f1', { textContent: 'Bye', contentSig: 't:Bye' })]),
    );
    expect(diff.changes[0].kinds).toEqual(['textChanged']);
  });
  it('typeChanged', () => {
    const d = diffDesignRevisions(side([el('f1')]), side([el('f1', { itemType: 'button' })]));
    expect(d.changes[0].kinds).toEqual(['typeChanged']);
  });
  it('moved beyond 4 CSS px (images are stored at DESIGN_IMAGE_SCALE 2)', () => {
    // from 1000 image px wide: x=100; to 500 wide: x=109 (9 image px = 4.5 CSS px), same width and y
    const d = diffDesignRevisions(
      side([el('f1', { bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } })], 1000, 1000),
      side([el('f1', { bbox: { x: 109 / 500, y: 0.1, w: 200 / 500, h: 0.1 } })], 500, 1000),
    );
    expect(d.changes[0].kinds).toEqual(['moved']);
  });
  it('not moved at 3.5 CSS px (7 image px)', () => {
    const d = diffDesignRevisions(
      side([el('f1', { bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } })], 1000, 1000),
      side([el('f1', { bbox: { x: 107 / 500, y: 0.1, w: 200 / 500, h: 0.1 } })], 500, 1000),
    );
    expect(d.changes).toEqual([]);
  });
  it('the threshold is in CSS px: 4 CSS px at scale 2 is 8 image px', () => {
    expect(DESIGN_IMAGE_SCALE).toBe(2);
    const at = (dx: number) =>
      diffDesignRevisions(
        side([el('f1', { bbox: { x: 100 / 1000, y: 0.1, w: 0.2, h: 0.1 } })], 1000, 1000),
        side([el('f1', { bbox: { x: (100 + dx) / 1000, y: 0.1, w: 0.2, h: 0.1 } })], 1000, 1000),
      ).counts.moved;
    expect([at(5), at(8), at(9)]).toEqual([0, 0, 1]);
  });
  it('text and move together', () => {
    const d = diffDesignRevisions(
      side([el('f1')]),
      side([el('f1', { textContent: 'Other', bbox: { x: 0.5, y: 0.5, w: 0.2, h: 0.1 } })]),
    );
    expect(d.changes[0].kinds).toEqual(['textChanged', 'moved']);
    expect(d.counts).toMatchObject({ textChanged: 1, moved: 1 });
  });
  it('positional ids are uncomparable, never unchanged', () => {
    const d = diffDesignRevisions(
      side([el('html:0.1'), el('html:0.2')]),
      side([el('html:0.1', { textContent: 'X' }), el('html:0.2'), el('html:0.3')]),
    );
    expect(d.changes).toEqual([]);
    expect(d.uncomparable).toEqual({ from: 2, to: 3 });
  });
  it('figma ids are matched', () => {
    const d = diffDesignRevisions(
      side([el('12:34'), el('12:35')]),
      side([el('12:34'), el('12:36', { bbox: { x: 0, y: 0, w: 0.1, h: 0.1 } })]),
    );
    expect(d.changes.map((c) => [c.figmaNodeId, c.kinds[0]])).toEqual([
      ['12:36', 'added'],
      ['12:35', 'removed'],
    ]);
  });
  it('name prefers the to side', () => {
    const d = diffDesignRevisions(
      side([el('f1', { figmaName: 'Old' })]),
      side([el('f1', { figmaName: 'New', itemType: 'button' })]),
    );
    expect(d.changes[0].name).toBe('New');
  });
});
