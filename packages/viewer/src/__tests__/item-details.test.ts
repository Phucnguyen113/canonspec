import { describe, expect, it } from 'vitest';
import { buildSpecBundleRefs, buildSpecGraph, type SpecGraphInput } from '@canonspec/shared';
import type { ReadingAc, ReadingCard, ReadingMeta, ReadingState, SpecBundle, SpecBundleReading } from '@canonspec/shared';
import { cardAcs, cardMatchesSection, defaultOpen, otherBacklinks, otherTargets, relatedRules } from '../item-details';

const meta = (state: ReadingState = 'current'): ReadingMeta => ({ state, sources: [], added: null, changes: [], acks: [] });
const ac = (id: string, over: Partial<ReadingAc> = {}): ReadingAc => ({ ...meta(), id, key: id, title: null, given: '', when: '', then: '', wait: null, ...over });
const card = (id: string, over: Partial<ReadingCard> = {}): ReadingCard => ({
  ...meta(), id, kind: 'item', key: id, name: {}, itemType: 'Text', sectionId: null, nodeId: id, noBoxReason: null, detail: null,
  description: {}, facts: {}, gaps: {}, acs: [], questions: [], closedQuestions: 0, unrewritten: [], ...over,
});
const reading = (cards: ReadingCard[]) => ({ cards, screenGroup: { acs: [], questions: [] }, pieces: {} }) as unknown as SpecBundleReading;

describe('ACs of a card', () => {
  const shared = ac('AC-2', { alsoOn: ['b'] });
  const r = reading([card('a', { acs: [ac('AC-1'), shared] }), card('b', { acs: [ac('AC-3')] }), card('c')]);

  it('holds its own, then those it shares with an earlier card', () => {
    expect(cardAcs(r, 'a').map((a) => a.id)).toEqual(['AC-1', 'AC-2']);
    expect(cardAcs(r, 'b').map((a) => a.id)).toEqual(['AC-3', 'AC-2']);
    expect(cardAcs(r, 'c')).toEqual([]);
  });

  it('names the other targets from either side', () => {
    expect(otherTargets(r, shared, 'a').map((c) => c.id)).toEqual(['b']);
    expect(otherTargets(r, shared, 'b').map((c) => c.id)).toEqual(['a']);
    expect(otherTargets(r, r.cards[0].acs[0], 'a')).toEqual([]);
  });
});

describe('rules of an item', () => {
  const target = (isRule: boolean, broken = false) => ({ kind: 'node', label: {}, isRule, broken, exported: true });
  const bundle = (over: Partial<SpecBundle> = {}) =>
    ({
      logic: [{ id: 'r2' }, { id: 'r3' }],
      refs: {
        targets: { 'node:r1': target(true), 'node:r2': target(true), 'node:r4': target(true), 'node:gone': target(true, true), 'node:x': target(false), 'node:i': target(true) },
        outgoing: { 'node:i': ['node:r1', 'node:x', 'node:r2', 'node:gone', 'node:i'], 'reading:i': ['node:r2', 'node:r4'] },
        incoming: { 'node:i': [{ from: 'node:r2' }, { from: 'node:r3' }, { from: 'node:other' }, { from: 'flow:f' }, { from: 'node:i' }] },
      },
      ...over,
    }) as unknown as SpecBundle;

  it('lists rules it mentions, then rules that mention it, each once and never itself', () => {
    expect(relatedRules(bundle(), 'i')).toEqual(['node:r1', 'node:r2', 'node:r4', 'node:r3']);
  });

  it('knows a rule from its card when the bundle has no published copy of it', () => {
    const b = bundle({ logic: undefined, reading: reading([card('r3', { kind: 'part' }), card('other')]) });
    expect(relatedRules(b, 'i')).toEqual(['node:r1', 'node:r2', 'node:r4', 'node:r3']);
  });

  it('finds a draft rule that mentions the item, which has no backlink', () => {
    const b = bundle({ logic: undefined, reading: reading([card('draft', { kind: 'part' })]) });
    b.refs!.outgoing!['reading:draft'] = ['node:i'];
    expect(relatedRules(b, 'i')).toEqual(['node:r1', 'node:r2', 'node:r4', 'node:draft']);
  });

  it('leaves a rule that is not in a customer file out of it', () => {
    const b = bundle();
    b.refs!.targets['node:r1'].exported = false;
    expect(relatedRules(b, 'i')).toEqual(['node:r2', 'node:r4', 'node:r3']);
    expect(relatedRules({ ...b, reading: reading([]) }, 'i')).toContain('node:r1');
  });

  it('is empty without refs', () => {
    expect(relatedRules(bundle({ refs: undefined }), 'i')).toEqual([]);
  });

  it('leaves the other backlinks for the "mentioned in" list', () => {
    expect(otherBacklinks(bundle(), 'i').map((b) => b.from)).toEqual(['node:other', 'flow:f', 'node:i']);
  });
});

describe('what a filter opens', () => {
  it('opens the section that holds the match', () => {
    const c = card('a', { questions: [{ ...meta('notRewritten') } as ReadingCard['questions'][number]] });
    expect(cardMatchesSection(c, [ac('x', meta('stale'))], 'ac', 'stale')).toBe(true);
    expect(cardMatchesSection(c, [ac('x', meta('removed'))], 'ac', 'stale')).toBe(true);
    expect(cardMatchesSection(c, [ac('x')], 'ac', 'stale')).toBe(false);
    expect(cardMatchesSection(c, [], 'question', 'notRewritten')).toBe(true);
    expect(cardMatchesSection(card('a', { state: 'stale' }), [], 'source', 'stale')).toBe(true);
    expect(cardMatchesSection(card('a', { unrewritten: ['p'] }), [], 'source', 'notRewritten')).toBe(true);
    expect(cardMatchesSection(card('a', { unrewritten: ['p'] }), [], 'source', 'stale')).toBe(false);
    expect(cardMatchesSection(card('a', { state: 'stale' }), [], 'rule', 'stale')).toBe(false);
  });

  it('is closed unless everything is open or the filter matches', () => {
    expect(defaultOpen({ openAll: false, filter: null, matches: true })).toBe(false);
    expect(defaultOpen({ openAll: true, filter: null, matches: false })).toBe(true);
    expect(defaultOpen({ openAll: false, filter: 'stale', matches: true })).toBe(true);
    expect(defaultOpen({ openAll: false, filter: 'stale', matches: false })).toBe(false);
  });
});

describe('rules of an item, from the refs the server builds', () => {
  const rule = { include: true, specScope: 'screen', anchorStatus: 'confirmed', status: 'review', hasBbox: false, hasDesign: false, hasSpec: true };
  const node = (id: string, over: object = {}) => ({
    id, screenId: 's', badge: 1, ruleNumber: null, itemName: { vi: id }, specScope: 'node', itemStatus: 'review',
    inclusion: { ...rule, specScope: 'node', hasBbox: true, hasDesign: true }, logic: null, sharedSpecId: null, ...over,
  });
  const part = (id: string, n: number, status: string, logic: object | null = null) =>
    node(id, { ruleNumber: n, specScope: 'screen', itemStatus: status, inclusion: { ...rule, status }, logic });
  const graph = buildSpecGraph({
    languages: ['vi'], screens: [{ id: 's', code: 'S', name: 'S', status: 'approved' }], sections: [], designs: [],
    nodes: [node('placed'), node('off'), part('r1', 1, 'review'), part('draft', 2, 'draft', { vi: 'áp dụng cho [@p](spec:node/placed)' })],
    sharedSpecs: [], flows: [], overview: null, actors: [],
  } as unknown as SpecGraphInput);
  const cards = [card('placed', { facts: { vi: 'theo [@r](spec:node/r1)' } }), card('off', { nodeId: null, description: { vi: 'theo [@r](spec:node/r1)' } }), card('r1', { kind: 'part' }), card('draft', { kind: 'part', description: { vi: 'áp dụng cho [@p](spec:node/placed)' } })];
  const refs = buildSpecBundleRefs({
    graph, languages: ['vi'], audience: 'team', hrefFor: () => undefined, screenId: 's', bundleNodeIds: ['placed', 'r1'],
    texts: cards.map((c) => ({ key: `reading:${c.id}`, logic: { vi: [c.description.vi, c.facts.vi].filter(Boolean).join('\n') } })),
  });
  const bundle = { reading: reading(cards), refs } as unknown as SpecBundle;

  it('finds a rule named only in the facts, and a draft rule that names the item', () => {
    expect(relatedRules(bundle, 'placed')).toEqual(['node:r1', 'node:draft']);
  });

  it('finds the rule of an item that is not on the design', () => {
    expect(relatedRules(bundle, 'off')).toEqual(['node:r1']);
  });
});

describe('rules an item names by code, as imported text does', () => {
  const rules = [card('r1', { kind: 'part', key: 'BR-1' }), card('r10', { kind: 'part', key: 'BR-10' }), card('u2', { kind: 'part', key: 'UI-2' }), card('roles', { kind: 'part', key: 'ROLES' })];
  const named = (vi: string, over: Partial<ReadingCard> = {}) =>
    relatedRules({ reading: reading([card('i', { description: { vi }, ...over }), ...rules]) } as unknown as SpecBundle, 'i');

  it('reads the codes in the description, facts and gaps, each once', () => {
    expect(named('Sắp theo cột (UI-2).', { facts: { vi: 'theo BR-1, BR-1' }, gaps: { vi: 'chưa rõ BR-10' } })).toEqual(['node:u2', 'node:r1', 'node:r10']);
    expect(named('BR-1/BR-10')).toEqual(['node:r1', 'node:r10']);
  });

  it('takes whole codes only', () => {
    expect(named('BR-10')).toEqual(['node:r10']);
    expect(named('BR-100, BR-1.2, BR-1-2, XBR-1, A-BR-1, ROLES, BR-7')).toEqual([]);
    expect(named('Kết thúc bằng BR-1.')).toEqual(['node:r1']);
  });

  it("leaves out another screen's rule and the text of a link", () => {
    expect(named('theo sc0102/BR-1 và [BR-10 Màn khác](spec:node/zz) và [BR-1](../b.md#br-1)')).toEqual([]);
  });

  it('reads the code in a link within the same page, as the source files write it', () => {
    expect(named('[Mặc định: BR-1](#br-1)')).toEqual(['node:r1']);
  });

  it('lists a rule both linked and named once, and a rule never lists itself', () => {
    const cards = [card('i', { description: { vi: '[@x](spec:node/r1) (BR-1)' } }), card('r1', { kind: 'part', key: 'BR-1', description: { vi: 'BR-1 đi cùng BR-10' } }), rules[1]];
    const refs = { targets: { 'node:r1': { kind: 'node', label: {}, isRule: true, broken: false, exported: true } }, outgoing: { 'reading:i': ['node:r1'] }, incoming: {} };
    const b = { reading: reading(cards), refs } as unknown as SpecBundle;
    expect(relatedRules(b, 'i')).toEqual(['node:r1']);
    expect(relatedRules(b, 'r1')).toEqual(['node:r10']);
  });

  it('in a file with no block, names only the published rules', () => {
    const b = { nodes: [{ id: 'i', badge: 1 }], specs: { i: { logic: { vi: 'theo BR-1, BR-2 và BR-3' } } }, logic: [{ id: 'p1', badge: 9, externalKey: 'BR-1', name: {}, logic: {} }, { id: 'p2', badge: 10, ruleNumber: 2, name: {}, logic: {} }] } as unknown as SpecBundle;
    expect(relatedRules(b, 'i')).toEqual(['node:p1', 'node:p2']);
  });
});

describe('rules that name an item by code', () => {
  const rule = (id: string, key: string, vi: string) => card(id, { kind: 'part', key, description: { vi } });
  const of = (cards: ReadingCard[], id: string) =>
    relatedRules({ screen: { meta: { screenId: 'sc0104' } }, reading: reading(cards) } as unknown as SpecBundle, id);
  const item = (key: string) => card('i', { key });

  it('lists the rule on each item it names, after the rules the item names', () => {
    const cards = [card('i', { key: 'B9', description: { vi: 'theo BR-2' } }), card('j', { key: 'B10' }), rule('r1', 'BR-1', 'Từ ô từ ngày (B9) đến ô đến ngày (B10)'), rule('r2', 'BR-2', '')];
    expect(of(cards, 'i')).toEqual(['node:r2', 'node:r1']);
    expect(of(cards, 'j')).toEqual(['node:r1']);
    expect(of(cards, 'r2')).toEqual([]);
  });

  it('takes whole codes only, and never a hand-made item\u2019s plain number', () => {
    expect(of([item('B1'), rule('r', 'BR-1', 'B10, B1.2, AB1, B1-2')], 'i')).toEqual([]);
    expect(of([item('12'), rule('r', 'BR-1', 'tối đa 12 ký tự (12)')], 'i')).toEqual([]);
  });

  it('reads rules only, not the error list or the history', () => {
    expect(of([item('B1'), rule('e', 'ERRORS', 'Nút lưu (B1)'), rule('h', 'HISTORY', 'sửa B1')], 'i')).toEqual([]);
  });

  it("leaves out a code said to be another screen's, in both directions", () => {
    for (const text of ['Nút `編集` (B1, nút sửa) ở sc0102 Chi tiết', 'khối thông tin (B1 của sc0103 Đăng ký)', 'theo sc0102 Chi tiết sách (B1 đến B12)', 'theo sc0102 Chi tiết sách (A9 đến B1)']) {
      expect(of([item('B1'), rule('r', 'BR-1', text)], 'i'), text).toEqual([]);
    }
    expect(of([card('i', { key: 'B1', description: { vi: 'như BR-1 của sc0102' } }), rule('r', 'BR-1', '')], 'i')).toEqual([]);
  });

  it('keeps a code whose sentence only goes on to another screen, or names this one', () => {
    for (const text of ['Bấm nút duyệt (B1, nút duyệt) thì sc0105 Hộp thoại mở', 'Nút sửa (B1) ở sc0104 Danh sách']) {
      expect(of([item('B1'), rule('r', 'BR-1', text)], 'i'), text).toEqual(['node:r']);
    }
  });

  it('does not take the F5 key for item F5', () => {
    expect(of([item('F5'), rule('r', 'BR-1', 'tải lại trang (F5), nhấn phím F5')], 'i')).toEqual([]);
    expect(of([item('F5'), rule('r', 'BR-1', 'tải lại trang (F5) thì ô hỏng hóc (F5) trống')], 'i')).toEqual(['node:r']);
  });

  it('works in a file with no block', () => {
    const b = { nodes: [{ id: 'i', badge: 1, externalKey: 'B1' }], specs: {}, logic: [{ id: 'p', badge: 9, externalKey: 'BR-1', name: {}, logic: { vi: 'ô (B1)' } }] } as unknown as SpecBundle;
    expect(relatedRules(b, 'i')).toEqual(['node:p']);
  });
});
