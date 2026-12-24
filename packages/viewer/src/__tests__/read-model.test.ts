import { describe, expect, it } from 'vitest';
import type {
  ReadingAc,
  ReadingCard,
  ReadingMeta,
  ReadingQuestion,
  ReadingState,
  SpecBundle,
  SpecBundleReading,
  SpecSection,
} from '@canonspec/shared';
import { availableLanguages, otherNameLang, readTabs, startMode, waitShown } from '../read-model';

function meta(state: ReadingState = 'current'): ReadingMeta {
  return { state, sources: [], added: null, changes: [], acks: [] };
}

function ac(id: string, state: ReadingState = 'current'): ReadingAc {
  return { ...meta(state), id, key: id.toUpperCase(), title: null, given: '', when: '', then: '', wait: null };
}

function question(id: string, state: ReadingState = 'current'): ReadingQuestion {
  return { ...meta(state), id, key: id, status: 'open', priority: 'normal', body: { vi: 'hỏi' }, answer: {}, issue: null };
}

function card(id: string, over: Partial<ReadingCard> = {}): ReadingCard {
  return {
    ...meta(),
    id,
    kind: 'item',
    key: id.toUpperCase(),
    name: { vi: `Mục ${id}` },
    itemType: 'Text',
    sectionId: null,
    nodeId: null,
    noBoxReason: null,
    detail: null,
    description: {},
    facts: {},
    gaps: {},
    acs: [],
    questions: [],
    closedQuestions: 0,
    unrewritten: [],
    ...over,
  };
}

function reading(cards: ReadingCard[], screenGroup: SpecBundleReading['screenGroup'] = { acs: [], questions: [] }): SpecBundleReading {
  return {
    owned: true,
    source: null,
    counts: { acs: 0, acsTestableNow: 0, openQuestions: 0, stale: 0, notRewritten: 0, notShown: 0, acksWaitingReview: 0 },
    warnings: [],
    acContext: null,
    cards,
    screenGroup,
    screenMeta: meta(),
    pieces: {},
  };
}

const sections: SpecSection[] = [
  // Deliberately out of order: tabs follow `order`, not array position.
  { id: 's2', code: 'S2', name: { vi: 'Kết quả' }, order: 2 },
  { id: 's1', code: 'S1', name: { vi: 'Tìm kiếm' }, order: 1 },
  { id: 's3', code: 'S3', name: { vi: 'Trống' }, order: 3 },
];

describe('readTabs', () => {
  it('tabs follow sections, then parts, then screen', () => {
    const r = reading(
      [
        card('b1', { sectionId: 's1' }),
        card('b2', { sectionId: 's2' }),
        card('b3', { sectionId: 's1' }),
        card('b4', { sectionId: null }),
        card('b5', { sectionId: 'gone' }),
        card('roles', { kind: 'part', sectionId: null }),
        card('errors', { kind: 'part', sectionId: 's1' }),
      ],
      { acs: [ac('ac-9')], questions: [] },
    );
    const tabs = readTabs(r, sections, null);
    expect(tabs.map((t) => t.id)).toEqual(['s1', 's2', 'none', 'parts', 'screen']);
    expect(tabs[0].label).toEqual({ vi: 'Tìm kiếm' });
    // Server order within a group is kept, never re-sorted.
    expect(tabs[0].cards.map((c) => c.id)).toEqual(['b1', 'b3']);
    expect(tabs[2].label).toBe('none');
    expect(tabs[2].cards.map((c) => c.id)).toEqual(['b4', 'b5']);
    expect(tabs[3].label).toBe('parts');
    expect(tabs[3].cards.map((c) => c.id)).toEqual(['roles', 'errors']);
    expect(tabs[4].label).toBe('screen');
    expect(tabs[4].cards).toEqual([]);
    expect(tabs[4].screen?.acs.map((a) => a.id)).toEqual(['ac-9']);
  });

  it('every card appears exactly once', () => {
    const cards = [card('a', { sectionId: 's2' }), card('b'), card('c', { kind: 'part' }), card('d', { sectionId: 's1' })];
    const ids = readTabs(reading(cards), sections, null).flatMap((t) => t.cards.map((c) => c.id));
    expect(ids.sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('empty screen group → no screen tab', () => {
    const tabs = readTabs(reading([card('b1', { sectionId: 's1' })]), sections, null);
    expect(tabs.map((t) => t.id)).toEqual(['s1']);
  });

  it('filter stale keeps a card whose AC is stale', () => {
    const r = reading([
      card('cur', { sectionId: 's1', acs: [ac('a1')] }),
      card('acStale', { sectionId: 's1', acs: [ac('a2'), ac('a3', 'stale')] }),
      card('qRemoved', { sectionId: 's2', questions: [question('q1', 'removed')] }),
      card('self', { kind: 'part', ...meta('stale') }),
      card('nr', { sectionId: 's2', ...meta('notRewritten') }),
    ]);
    const tabs = readTabs(r, sections, 'stale');
    expect(tabs.flatMap((t) => t.cards.map((c) => c.id))).toEqual(['acStale', 'qRemoved', 'self']);
    // A kept card keeps all its ACs, not only the stale one.
    expect(tabs[0].cards[0].acs).toHaveLength(2);
  });

  it('filter notRewritten keeps a card, AC or question not rewritten, or a card with unrewritten pieces', () => {
    const r = reading([
      card('cur', { sectionId: 's1' }),
      card('stale', { sectionId: 's1', ...meta('stale') }),
      card('self', { sectionId: 's1', ...meta('notRewritten') }),
      card('acNr', { sectionId: 's2', acs: [ac('a1', 'notRewritten')] }),
      card('qNr', { sectionId: 's2', questions: [question('q1', 'notRewritten')] }),
      card('pieces', { kind: 'part', unrewritten: ['p1'] }),
    ]);
    expect(readTabs(r, sections, 'notRewritten').flatMap((t) => t.cards.map((c) => c.id))).toEqual([
      'self',
      'acNr',
      'qNr',
      'pieces',
    ]);
  });

  it('a filter keeps only the matching screen-group elements and drops empty tabs', () => {
    const r = reading([card('cur', { sectionId: 's1' })], {
      acs: [ac('a1'), ac('a2', 'stale')],
      questions: [question('q1')],
    });
    const stale = readTabs(r, sections, 'stale');
    expect(stale.map((t) => t.id)).toEqual(['screen']);
    expect(stale[0].screen).toEqual({ acs: [r.screenGroup.acs[1]], questions: [] });
    expect(readTabs(r, sections, 'notRewritten')).toEqual([]);
  });
});

function bundle(over: Partial<SpecBundle> = {}): SpecBundle {
  return {
    screen: { id: 's', name: 'S', meta: {} },
    designs: [],
    sections: [],
    nodes: [],
    specs: {},
    lang: 'vi',
    chrome: 'vi',
    languages: [
      { code: 'vi', label: 'Tiếng Việt' },
      { code: 'en', label: 'English' },
      { code: 'ja', label: '日本語' },
    ],
    mode: 'explore',
    ...over,
  };
}

describe('startMode', () => {
  const designs = [{ id: 'd1' }] as SpecBundle['designs'];
  it('takes the option, then the bundle mode, else explore', () => {
    expect(startMode(bundle({ designs, mode: 'explore' }), 'table')).toBe('table');
    expect(startMode(bundle({ designs, mode: 'table' }), undefined)).toBe('table');
    expect(startMode(bundle({ designs, mode: undefined }), undefined)).toBe('explore');
  });

  it('is table for a screen with no design but cards to read', () => {
    expect(startMode(bundle({ designs: [], mode: 'explore', reading: reading([]) }), undefined)).toBe('table');
    expect(startMode(bundle({ designs: [], mode: 'explore' }), undefined)).toBe('explore');
  });
});

describe('otherNameLang', () => {
  it('is the first other language a card name is written in', () => {
    const r = reading([card('a', { name: { vi: 'Tên', en: '', ja: '名前' } })]);
    expect(otherNameLang(bundle({ reading: r }), 'vi')?.code).toBe('ja');
    expect(otherNameLang(bundle({ reading: r }), 'ja')?.code).toBe('vi');
  });

  it('is null when no card has a name in another language', () => {
    expect(otherNameLang(bundle({ reading: reading([card('a')]) }), 'vi')).toBeNull();
    expect(otherNameLang(bundle(), 'vi')).toBeNull();
  });
});

describe('waitShown', () => {
  it('an AC shows its wait only while the question is open (the header counts it testable otherwise)', () => {
    expect(waitShown({ ...ac('a'), wait: { key: 'Q1', status: 'open' } })).toBe(true);
    expect(waitShown({ ...ac('a'), wait: { key: 'Q1', status: 'answered' } })).toBe(false);
    expect(waitShown({ ...ac('a'), wait: { key: 'Q1', status: 'closed' } })).toBe(false);
    expect(waitShown(ac('a'))).toBe(false);
  });
});

describe('availableLanguages', () => {
  const codes = (b: SpecBundle) => availableLanguages(b).map((l) => l.code);

  it('a language with text nowhere has no button', () => {
    expect(codes(bundle({ nodes: [{ id: 'n', bbox: { x: 0, y: 0, w: 1, h: 1 }, designId: 'd', zOrder: 0, badge: 1, itemType: 'Text', name: { vi: 'A' } }] }))).toEqual(['vi']);
  });

  it('text only in reading cards (name, description or facts) keeps the language', () => {
    const r = reading([card('a', { name: { vi: 'A' } }), card('b', { name: {}, description: { en: 'Desc' } }), card('c', { name: {}, facts: { ja: '- x' } })]);
    expect(codes(bundle({ reading: r }))).toEqual(['vi', 'en', 'ja']);
  });

  it('blank text does not count', () => {
    expect(codes(bundle({ reading: reading([card('a', { name: { vi: 'A', en: '  ' } })]) }))).toEqual(['vi']);
  });
});
