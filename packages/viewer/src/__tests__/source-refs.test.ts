import { describe, expect, it } from 'vitest';
import type { ReadingMeta, ReadingPiece, SpecBundle } from '@canonspec/shared';
import { cardMetaById, sourceRefs } from '../source-refs';

const FILE = 'specs/sc01/sc01_SPEC.md';

function piece(key: string, line: number, over: Partial<ReadingPiece> = {}): ReadingPiece {
  const path = over.path ?? FILE;
  return { key, scope: 'sc01', path, lineStart: line, lineEnd: line, url: `https://github.com/o/r/blob/c/${path}?plain=1#L${line}`, text: '', removed: false, ...over };
}

function meta(...pieces: string[]): ReadingMeta {
  return { state: 'current', sources: pieces.map((p) => ({ piece: p, mode: 'rewritten' as const, current: true })), added: null, changes: [], acks: [] };
}

describe('sourceRefs', () => {
  it("puts the item's own row first, then the file's order", () => {
    const pieces = { d: piece('data:B1', 10), r: piece('BR-1', 15), i: piece('item:B1', 20) };
    expect(sourceRefs(meta('d', 'r', 'i'), pieces).map((r) => r.label)).toEqual(['L20', 'L10', 'L15']);
  });

  it('names the file when it is not the first one, and the piece and path in the title', () => {
    const pieces = { a: piece('BR-1', 5), b: piece('_common/loan', 3, { path: 'specs/_common/loan.md', lineEnd: 9 }) };
    const refs = sourceRefs(meta('a', 'b'), pieces);
    expect(refs.map((r) => r.label)).toEqual(['L5', 'loan.md L3–L9']);
    expect(refs[0].title).toBe(`BR-1 · ${FILE}:L5`);
    expect(refs[1].url).toBe(pieces.b.url);
  });

  it('gives one link for pieces cut from the same lines', () => {
    const pieces = { q: piece('Q1', 7), s: piece('Q1#state', 7) };
    expect(sourceRefs(meta('q', 's'), pieces)).toHaveLength(1);
  });

  it('leaves out a piece with no link, an unsafe one, and one the bundle does not hold', () => {
    const pieces = { a: piece('A', 1, { url: null }), b: piece('B', 2, { url: 'javascript:alert(1)' }) };
    expect(sourceRefs(meta('a', 'b', 'gone'), pieces)).toEqual([]);
  });
});

describe('cardMetaById', () => {
  it('finds the source of an item or rule by its id, and nothing without a reading block', () => {
    const c = { ...meta('a'), id: 'n1' };
    const bundle = { reading: { cards: [c] } } as unknown as SpecBundle;
    expect(cardMetaById(bundle, 'n1')).toBe(c);
    expect(cardMetaById(bundle, 'n2')).toBeNull();
    expect(cardMetaById({} as SpecBundle, 'n1')).toBeNull();
  });
});
