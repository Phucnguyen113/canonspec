import { describe, expect, it } from 'vitest';
import { matchItems, type MatchableItem, type MatchCandidate } from '../match-items';

function item(index: number, en: string, ja: string, itemType: MatchableItem['itemType']): MatchableItem {
  // `en`/`ja` here are the roles those languages play in the default template: layer names are
  // English-ish, design text is Japanese.
  return { index, itemName: { layerName: en, designText: ja }, itemType };
}

function candidate(
  figmaNodeId: string,
  badge: number,
  itemType: MatchCandidate['itemType'],
  opts: { figmaName?: string; textContent?: string; figmaComponentId?: string } = {},
): MatchCandidate {
  return {
    figmaNodeId,
    badge,
    itemType,
    figmaName: opts.figmaName ?? figmaNodeId,
    textContent: opts.textContent,
    figmaComponentId: opts.figmaComponentId,
    bbox: { x: 0, y: 0, w: 0.1, h: 0.1 },
  };
}

describe('matchItems', () => {
  it('matches via ja exact match against textContent', () => {
    const items = [item(0, 'Login', 'ログイン', 'Button')];
    const candidates = [candidate('c1', 1, 'Button', { figmaName: 'generic_button', textContent: 'ログイン' })];

    const result = matchItems(items, candidates);

    expect(result.assignments).toEqual([{ itemIndex: 0, candidate: candidates[0], score: expect.any(Number) }]);
    expect(result.ambiguousItemIndexes).toEqual([]);
  });

  it('matches via en token-overlap against figmaName', () => {
    const items = [item(0, 'Edit button', '', 'Button')];
    const candidates = [candidate('c1', 1, 'Button', { figmaName: 'Button/ Edit' })];

    const result = matchItems(items, candidates);

    expect(result.assignments).toHaveLength(1);
    expect(result.assignments[0].candidate.figmaNodeId).toBe('c1');
  });

  it('never assigns across incompatible types even when text matches', () => {
    const items = [item(0, 'Foo', 'Foo', 'Button')];
    const candidates = [candidate('c1', 1, 'Text', { textContent: 'Foo' })];

    const result = matchItems(items, candidates);

    expect(result.assignments).toEqual([]);
    expect(result.ambiguousItemIndexes).toEqual([]);
  });

  it('treats candidate type Other as a wildcard', () => {
    const items = [item(0, 'Foo', 'Foo', 'Button')];
    const candidates = [candidate('c1', 1, 'Other', { textContent: 'Foo' })];

    const result = matchItems(items, candidates);

    expect(result.assignments).toHaveLength(1);
    expect(result.assignments[0].candidate.figmaNodeId).toBe('c1');
  });

  it('never assigns when there is zero text signal, even with a single candidate in the pool', () => {
    const items = [item(0, 'Email address', 'メールアドレス', 'Textbox')];
    const candidates = [candidate('c1', 1, 'Textbox', { figmaName: 'unrelated_frame_42', textContent: 'unrelated content' })];

    const result = matchItems(items, candidates);

    expect(result.assignments).toEqual([]);
    expect(result.ambiguousItemIndexes).toEqual([]);
  });

  it('marks an item ambiguous when its top two candidates tie on text score, and assigns neither', () => {
    const items = [item(0, 'Password', 'パスワード', 'Textbox')];
    const candidates = [
      candidate('c1', 1, 'Textbox', { textContent: 'パスワード' }),
      candidate('c2', 2, 'Textbox', { textContent: 'パスワード' }),
    ];

    const result = matchItems(items, candidates);

    expect(result.assignments).toEqual([]);
    expect(result.ambiguousItemIndexes).toEqual([0]);
  });

  it('assigns only the higher-scoring item when two items both have real (but unequal) signal for the same single candidate', () => {
    const items = [item(0, 'Email', '', 'Textbox'), item(1, 'Email address', '', 'Textbox')];
    // Both items token-overlap-match c1's figmaName ('Email address input') -- item 1 overlaps
    // 2 of its 3 tokens ('email', 'address'), item 0 only 1 ('email'), so item 1 scores higher.
    // Real contention over one candidate, not a same-item ambiguity or a no-signal case.
    const candidates = [candidate('c1', 1, 'Textbox', { figmaName: 'Email address input' })];

    const result = matchItems(items, candidates);

    expect(result.assignments).toEqual([{ itemIndex: 1, candidate: candidates[0], score: expect.any(Number) }]);
    expect(result.ambiguousItemIndexes).toEqual([]);
  });

  it('breaks a cross-item score tie for the same contested candidate using order consistency', () => {
    // item0 and item1 each have exactly one valid candidate (c1), so neither is ambiguous on
    // its own (an item needs 2+ candidates to trigger the ambiguity check) -- but both pairs
    // score identically, so only order (item0's low index vs. c1's low badge is consistent;
    // item1's high index vs. c1's low badge is not) decides who wins the shared candidate.
    const items = [item(0, 'Label', 'Label', 'Text'), item(1, 'Label', 'Label', 'Text')];
    const candidates = [candidate('c1', 1, 'Text', { textContent: 'Label' })];

    const result = matchItems(items, candidates);

    expect(result.ambiguousItemIndexes).toEqual([]);
    expect(result.assignments).toEqual([{ itemIndex: 0, candidate: candidates[0], score: expect.any(Number) }]);
  });

  it('does not create a substring match from a query/name shorter than the minimum length', () => {
    const items = [item(0, 'No', 'No', 'Text')];
    const candidates = [candidate('c1', 1, 'Text', { textContent: 'Notes about the following section' })];

    const result = matchItems(items, candidates);

    expect(result.assignments).toEqual([]);
    expect(result.ambiguousItemIndexes).toEqual([]);
  });
});
