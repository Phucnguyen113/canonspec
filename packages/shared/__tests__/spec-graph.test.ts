import { describe, expect, it } from 'vitest';
import {
  backlinksOf,
  buildSpecGraph,
  describeRefTargets,
  extractSpecRefs,
  formatRefTargetLabel,
  listRefTargets,
  referencesOf,
  refKeysIn,
  searchRefTargets,
  type SpecGraphInput,
  type SpecGraphNode,
} from '../spec-graph';

const exportedInclusion = { include: true, specScope: 'node', anchorStatus: 'confirmed', status: 'review', hasBbox: true, hasDesign: true, hasSpec: true };

function node(overrides: Partial<SpecGraphNode> & { id: string; screenId: string }): SpecGraphNode {
  return {
    badge: 1,
    ruleNumber: null,
    itemName: { vi: `Mục ${overrides.id}`, en: `Item ${overrides.id}` },
    specScope: 'node',
    itemStatus: 'review',
    inclusion: exportedInclusion,
    logic: null,
    sharedSpecId: null,
    ...overrides,
  };
}

function input(overrides: Partial<SpecGraphInput> = {}): SpecGraphInput {
  return {
    languages: ['vi', 'en'],
    screens: [
      { id: 'sA', code: 'Ad_A', name: 'Màn A', status: 'draft' },
      { id: 'sB', code: 'Ad_B', name: 'Màn B', status: 'approved' },
    ],
    sections: [{ id: 'secB', screenId: 'sB', code: 'S1', name: { vi: 'Khu 1' } }],
    designs: [{ id: 'dB', screenId: 'sB', label: 'Popup lỗi' }],
    nodes: [],
    sharedSpecs: [],
    flows: [],
    overview: null,
    actors: [],
    ...overrides,
  };
}

describe('extractSpecRefs', () => {
  it('returns each ref with its label and the sentence around it', () => {
    const refs = extractSpecRefs('Bấm **Gửi** thì chuyển sang [@Ad_B #2 Nút](spec:node/b2).\n\n- Mục khác [@Ad_B](spec:screen/sB)');
    expect(refs).toEqual([
      { kind: 'node', id: 'b2', label: 'Ad_B #2 Nút', context: 'Bấm Gửi thì chuyển sang @Ad_B #2 Nút.' },
      { kind: 'screen', id: 'sB', label: 'Ad_B', context: 'Mục khác @Ad_B' },
    ]);
  });

  // Review Focus 2.
  it('ignores ref-looking text inside a code span and an unknown kind', () => {
    expect(extractSpecRefs('`[@A](spec:node/a)` và [@B](spec:project/p)')).toEqual([]);
  });

  it('collects distinct keys across several Loc values', () => {
    expect(refKeysIn([{ vi: '[@a](spec:node/n1) [@b](spec:node/n1)', en: '[@c](spec:screen/s1)' }, null])).toEqual(['node:n1', 'screen:s1']);
  });

  it('quotes a ref in a table by its row, cells joined, without pipes', () => {
    const table = [
      '| Rule | Note |',
      '|---|---|',
      '| [@B1](spec:shared/c1) | **must** hold |',
      '|  | see [@Ad_B](spec:screen/sB) a \\| b |',
    ].join('\n');
    expect(extractSpecRefs(table).map((r) => r.context)).toEqual(['@B1 · must hold', 'see @Ad_B a | b']);
  });

  it('windows a long table row around the ref', () => {
    const [ref] = extractSpecRefs(`| h | i |\n|---|---|\n| ${'x'.repeat(300)} | [@A](spec:node/a) |`);
    expect(ref.context.startsWith('…')).toBe(true);
    expect(ref.context).toContain(' · @A');
  });

  it('windows a long paragraph around the ref', () => {
    const long = `${'x'.repeat(300)} [@A](spec:node/a) ${'y'.repeat(300)}`;
    const [ref] = extractSpecRefs(long);
    expect(ref.context.startsWith('…')).toBe(true);
    expect(ref.context.endsWith('…')).toBe(true);
    expect(ref.context).toContain('@A');
    expect(ref.context.length).toBeLessThanOrEqual(162);
  });
});

describe('buildSpecGraph', () => {
  it('builds a mention edge with per-language context and a union of languages', () => {
    const graph = buildSpecGraph(
      input({
        nodes: [
          node({ id: 'a1', screenId: 'sA', logic: { vi: 'Chuyển sang [@B2](spec:node/b2)', en: 'Go to [@B2](spec:node/b2)' } }),
          node({ id: 'b2', screenId: 'sB', badge: 2 }),
        ],
      }),
    );
    expect(graph.outgoing('node:a1')).toEqual([
      {
        from: 'node:a1',
        to: 'node:b2',
        via: 'mention',
        languages: ['vi', 'en'],
        context: [
          { language: 'vi', text: 'Chuyển sang @B2' },
          { language: 'en', text: 'Go to @B2' },
        ],
        broken: false,
        fallbackLabel: 'B2',
      },
    ]);
    expect(graph.incoming('node:b2').map((e) => e.from)).toEqual(['node:a1']);
  });

  it('ignores a self-reference', () => {
    const graph = buildSpecGraph(input({ nodes: [node({ id: 'a1', screenId: 'sA', logic: { vi: 'xem [@me](spec:node/a1)' } })] }));
    expect(graph.edges).toEqual([]);
  });

  it('marks an edge broken when the target is not in the project data', () => {
    const graph = buildSpecGraph(input({ nodes: [node({ id: 'a1', screenId: 'sA', logic: { vi: '[@Đã xoá](spec:node/gone)' } })] }));
    expect(graph.outgoing('node:a1')[0]).toMatchObject({ to: 'node:gone', broken: true, fallbackLabel: 'Đã xoá' });
    expect(graph.describe('node:gone', 'vi')).toBeNull();
  });

  it('never parses a consumer: one consumes edge, and the CS owns the mentions', () => {
    const graph = buildSpecGraph(
      input({
        nodes: [
          node({ id: 'a1', screenId: 'sA', sharedSpecId: 'cs1', logic: { vi: 'Áp dụng [@B](spec:screen/sB)' } }),
          node({ id: 'a2', screenId: 'sA', sharedSpecId: 'cs1', logic: { vi: 'Áp dụng [@B](spec:screen/sB)' } }),
        ],
        sharedSpecs: [{ id: 'cs1', code: 'CS-01', name: 'Múi giờ', logic: { vi: 'Áp dụng [@B](spec:screen/sB)' } }],
      }),
    );
    expect(graph.incoming('screen:sB').map((e) => e.from)).toEqual(['shared:cs1']);
    expect(graph.outgoing('node:a1')).toEqual([expect.objectContaining({ to: 'shared:cs1', via: 'consumes' })]);
    expect(referencesOf(graph, 'node:a1', 'vi')).toEqual([{ key: 'screen:sB', label: 'Màn B ·Ad_B', broken: false, viaShared: 'shared:cs1' }]);
  });

  it('collects refs to a screen, its sections and its designs for the screen popover', () => {
    const graph = buildSpecGraph(
      input({ nodes: [node({ id: 'a1', screenId: 'sA', logic: { vi: '[@x](spec:screen/sB) [@y](spec:section/secB) [@z](spec:design/dB)' } })] }),
    );
    expect(graph.incomingToScreen('sB').map((e) => e.to).sort()).toEqual(['design:dB', 'screen:sB', 'section:secB']);
  });

  it('walks depth 2 both ways without looping on a cycle', () => {
    const graph = buildSpecGraph(
      input({
        nodes: [
          node({ id: 'a1', screenId: 'sA', logic: { vi: '[@b](spec:node/b2)' } }),
          node({ id: 'b2', screenId: 'sB', logic: { vi: '[@a](spec:node/a1) [@c](spec:node/c3)' } }),
          node({ id: 'c3', screenId: 'sB' }),
        ],
      }),
    );
    const edges = graph.neighbors('node:a1', { depth: 2, direction: 'both' });
    const ids = edges.map((e) => `${e.from}>${e.to}@${e.depth}${e.direction}`);
    expect(ids).toEqual(['node:a1>node:b2@1out', 'node:b2>node:a1@1in', 'node:b2>node:c3@2out']);
  });
});

describe('describe / labels', () => {
  const graph = buildSpecGraph(
    input({
      nodes: [
        node({ id: 'b2', screenId: 'sB', badge: 5, itemName: { vi: 'Nút xác nhận', en: 'Confirm' } }),
        node({ id: 'b3', screenId: 'sB', badge: 7, ruleNumber: 6, specScope: 'screen', itemName: { en: 'Timezone' } }),
      ],
      sharedSpecs: [{ id: 'cs1', code: 'CS-03', name: 'Múi giờ', logic: { vi: 'giờ JST' } }],
    }),
  );

  it.each([
    ['node:b2', 'vi', 'Nút xác nhận ·Ad_B · #5'],
    ['node:b2', 'en', 'Confirm ·Ad_B · #5'],
    ['node:b3', 'vi', 'Timezone ·Ad_B · BR-6'],
    ['screen:sB', 'vi', 'Màn B ·Ad_B'],
    ['section:secB', 'vi', 'Khu 1 ·Ad_B · S1'],
    ['design:dB', 'vi', 'Popup lỗi ·Ad_B'],
    ['shared:cs1', 'vi', 'Múi giờ ·CS-03'],
  ] as const)('labels %s in %s', (key, language, label) => {
    expect(graph.describe(key, language)?.label).toBe(label);
  });

  it('puts BR-n, never BL-, in a rule target prefix', () => {
    const target = graph.describe('node:b3', 'vi')!;
    expect(target.prefix).toContain('BR-6');
    expect(target.prefix).not.toContain('BL-');
  });

  it('puts the name first and the code after, and drops the separator when there is no code', () => {
    expect(formatRefTargetLabel({ prefix: 'Ad_JF_004 · BR-6', name: 'Hạn thêm enterprise' }, 'vi', ['vi'])).toBe('Hạn thêm enterprise ·Ad_JF_004 · BR-6');
    expect(formatRefTargetLabel({ prefix: 'Ad_JF_003', name: { vi: 'Thông tin JF' } }, 'vi', ['vi'])).toBe('Thông tin JF ·Ad_JF_003');
    expect(formatRefTargetLabel({ prefix: '', name: 'Chỉ tên' }, 'vi', ['vi'])).toBe('Chỉ tên');
    expect(formatRefTargetLabel({ prefix: 'Ad_B · BR-2', name: { vi: '', en: 'Rule' } }, 'vi', ['vi', 'en'])).toBe('Rule ·Ad_B · BR-2');
  });

  it('re-labels a target in another language from its parts', () => {
    const target = graph.describe('node:b2', 'vi')!;
    expect(formatRefTargetLabel(target, 'en', ['vi', 'en'])).toBe('Confirm ·Ad_B · #5');
  });

  it('marks a node exported only when the export rule and a design allow it', () => {
    expect(graph.describe('node:b2', 'vi')?.exported).toBe(true);
    const hidden = buildSpecGraph(input({ nodes: [node({ id: 'x', screenId: 'sB', inclusion: { ...exportedInclusion, include: false } })] }));
    expect(hidden.describe('node:x', 'vi')?.exported).toBe(false);
  });

  // A screen with no design is still exported (its business logic ships with `designs: []`), so a
  // ref to it -- or to one of its published rules -- must link, peek and back-link like any other.
  it('marks a screen with no design, and its published business rule, exported', () => {
    const logicInclusion = { include: true, specScope: 'screen', anchorStatus: 'none', status: 'review', hasBbox: false, hasDesign: false, hasSpec: true };
    const g = buildSpecGraph(
      input({
        screens: [{ id: 'sC', code: 'Ad_C', name: 'Màn C', status: 'draft' }],
        sections: [{ id: 'secC', screenId: 'sC', code: 'S1', name: { vi: 'Khu 1' } }],
        designs: [],
        nodes: [node({ id: 'c1', screenId: 'sC', specScope: 'screen', inclusion: logicInclusion })],
      }),
    );
    expect(g.describe('screen:sC', 'vi')?.exported).toBe(true);
    expect(g.describe('section:secC', 'vi')?.exported).toBe(true);
    expect(g.describe('node:c1', 'vi')?.exported).toBe(true);
  });

  it('returns the logic an agent should read for a key, following a consumer to its CS', () => {
    const g = buildSpecGraph(
      input({
        nodes: [node({ id: 'a1', screenId: 'sA', sharedSpecId: 'cs1', logic: { vi: 'giờ JST' } })],
        sharedSpecs: [{ id: 'cs1', code: 'CS-03', name: 'Múi giờ', logic: { vi: 'giờ JST' } }],
      }),
    );
    expect(g.logicOf('node:a1')).toEqual({ vi: 'giờ JST' });
    expect(g.logicOf('shared:cs1')).toEqual({ vi: 'giờ JST' });
    expect(g.logicOf('screen:sA')).toBeNull();
  });
});

describe('backlinksOf', () => {
  it('lists mention sources with their context in the requested language, and CS consumers', () => {
    const graph = buildSpecGraph(
      input({
        nodes: [
          node({ id: 'a1', screenId: 'sA', logic: { vi: 'đi tới [@B](spec:screen/sB)', en: 'go to [@B](spec:screen/sB)' } }),
          node({ id: 'a2', screenId: 'sA', sharedSpecId: 'cs1' }),
        ],
        sharedSpecs: [{ id: 'cs1', code: 'CS-01', name: 'Quy tắc', logic: { vi: 'theo [@B](spec:screen/sB)' } }],
      }),
    );
    const backlinks = backlinksOf(graph, graph.incoming('screen:sB'), 'en');
    expect(backlinks.map((b) => [b.from.key, b.context, b.consumers?.map((c) => c.key)])).toEqual([
      ['node:a1', 'go to @B', undefined],
      ['shared:cs1', 'theo @B', ['node:a2']],
    ]);
  });
});

describe('backlinksOf dedupe', () => {
  it('lists a source once when it references both a screen and a design on it', () => {
    const graph = buildSpecGraph(
      input({
        nodes: [
          node({
            id: 'a1',
            screenId: 'sA',
            logic: { vi: 'tới [@B](spec:screen/sB) và [@D](spec:design/dB)', en: 'to [@B](spec:screen/sB) and [@D](spec:design/dB)' },
          }),
        ],
      }),
    );
    const backlinks = backlinksOf(graph, graph.incomingToScreen('sB'), 'vi');
    expect(backlinks.filter((b) => b.from.key === 'node:a1')).toHaveLength(1);
  });
});

describe('describeRefTargets / listRefTargets / searchRefTargets', () => {
  const data = input({
    nodes: [
      node({ id: 'b2', screenId: 'sB', badge: 5, itemName: { vi: 'Nút xác nhận' } }),
      node({ id: 'b9', screenId: 'sB', badge: 9, itemName: { vi: 'Ẩn' }, inclusion: { ...exportedInclusion, include: false } }),
    ],
  });

  it('describes only known keys', () => {
    expect(Object.keys(describeRefTargets(data, ['node:b2', 'node:gone', 'screen:sA'], 'vi')).sort()).toEqual(['node:b2', 'screen:sA']);
  });

  it('lists every target except include=false items', () => {
    const keys = listRefTargets(data, 'vi').map((t) => t.key);
    expect(keys).toContain('node:b2');
    expect(keys).not.toContain('node:b9');
    expect(keys).toEqual(expect.arrayContaining(['screen:sA', 'screen:sB', 'section:secB', 'design:dB']));
  });

  it('finds a keyed rule by its original ID and never by its generated number', () => {
    const d = input({
      nodes: [
        node({ id: 'k', screenId: 'sB', badge: 3, ruleNumber: 5, externalKey: 'BR-3', specScope: 'screen', itemName: { vi: 'Khoa' } }),
        node({ id: 'u', screenId: 'sB', badge: 4, ruleNumber: 6, specScope: 'screen', itemName: { vi: 'Tu do' } }),
      ],
    });
    const targets = listRefTargets(d, 'vi');
    expect(searchRefTargets(targets, 'br-3').map((t) => t.key)).toEqual(['node:k']);
    expect(searchRefTargets(targets, 'BR-5').map((t) => t.key)).toEqual([]);
    expect(searchRefTargets(targets, 'BR-6').map((t) => t.key)).toEqual(['node:u']);
  });

  it('matches without diacritics and returns nothing for a blank query', () => {
    const targets = listRefTargets(data, 'vi');
    expect(searchRefTargets(targets, 'nut xac').map((t) => t.key)).toEqual(['node:b2']);
    expect(searchRefTargets(targets, 'ad_a').map((t) => t.key)).toEqual(['screen:sA']);
    expect(searchRefTargets(targets, '   ')).toEqual([]);
  });

  it('keeps the screen itself in the results when its code also prefixes more items than the limit', () => {
    // A screen with many items: every item label is "<code> · #n ...", and "·" sorts before any
    // letter, so ranking by label alone pushed the screen past the 20-result cap.
    const many = input({ nodes: Array.from({ length: 30 }, (_, i) => node({ id: `n${i}`, screenId: 'sA', badge: i + 1 })) });
    const keys = searchRefTargets(listRefTargets(many, 'vi'), 'Ad_A').map((t) => t.key);
    expect(keys[0]).toBe('screen:sA');
    expect(keys).toHaveLength(20);
  });

  it('a query matching a screen name ranks the screen, then its sections/designs, then its items -- coarse first', () => {
    // Every target on screen sB matches "Màn B" only through its screen name (no label starts with
    // it), so they all tie on match quality and KIND_RANK decides. The trade-off, pinned: coarse
    // targets come first, so an item whose screen name matches sits behind every section and design
    // of that screen (sections and designs tie on kind and fall back to label order).
    const keys = searchRefTargets(listRefTargets(data, 'vi'), 'Màn B').map((t) => t.key);
    expect(keys).toEqual(['screen:sB', 'section:secB', 'design:dB', 'node:b2']);
  });

  it('ranks a label that starts with the query above one that only contains it', () => {
    const t = (key: 'node:x' | 'node:y', label: string) => ({ key, kind: 'node' as const, id: key, prefix: '', name: label, label, exported: true });
    expect(searchRefTargets([t('node:x', 'Xem Nút'), t('node:y', 'Nút gửi')], 'nut').map((r) => r.key)).toEqual(['node:y', 'node:x']);
  });

  it('finds a rule by its BR code, ranks it first, and does not match BR-60', () => {
    const rules = input({
      nodes: [
        node({ id: 'r6', screenId: 'sA', badge: 3, ruleNumber: 6, specScope: 'screen', itemName: { vi: 'Hạn thêm' } }),
        node({ id: 'r60', screenId: 'sA', badge: 4, ruleNumber: 60, specScope: 'screen', itemName: { vi: 'Khác' } }),
        node({ id: 'moved', screenId: 'sA', badge: 5, ruleNumber: 6, specScope: 'node', itemName: { vi: 'Đã chuyển' } }),
      ],
    });
    const targets = listRefTargets(rules, 'vi');
    for (const q of ['br6', 'BR-6', 'br 6']) expect(searchRefTargets(targets, q).map((t) => t.key)[0]).toBe('node:r6');
    expect(searchRefTargets(targets, 'br6').map((t) => t.key)).not.toContain('node:r60');
    expect(searchRefTargets(targets, 'br6').map((t) => t.key)).not.toContain('node:moved');
    expect(searchRefTargets(targets, 'hạn thêm').map((t) => t.key)).toEqual(['node:r6']);
  });

  it('a BR code query lists only rules with exactly that number, never BR-60..69 by label', () => {
    const rules = input({
      nodes: [
        node({ id: 'r6', screenId: 'sA', badge: 3, ruleNumber: 6, specScope: 'screen', itemName: { vi: 'Hạn thêm' } }),
        node({ id: 'r60', screenId: 'sA', badge: 4, ruleNumber: 60, specScope: 'screen', itemName: { vi: 'Khác' } }),
        node({ id: 'r61', screenId: 'sA', badge: 7, ruleNumber: 61, specScope: 'screen', itemName: { vi: 'Khác nữa' } }),
      ],
    });
    const targets = listRefTargets(rules, 'vi');
    for (const q of ['BR-6', 'br-6', 'br6']) expect(searchRefTargets(targets, q).map((t) => t.key)).toEqual(['node:r6']);
  });

  it('ranks the rule with that code on the current screen first, then the same code elsewhere', () => {
    const rules = input({
      nodes: [
        node({ id: 'a6', screenId: 'sA', badge: 3, ruleNumber: 6, specScope: 'screen', itemName: { vi: 'Ở A' } }),
        node({ id: 'b6', screenId: 'sB', badge: 3, ruleNumber: 6, specScope: 'screen', itemName: { vi: 'Ở B' } }),
      ],
    });
    const targets = listRefTargets(rules, 'vi');
    expect(searchRefTargets(targets, 'BR-6', { screenId: 'sB' }).map((t) => t.key)).toEqual(['node:b6', 'node:a6']);
    expect(searchRefTargets(targets, 'BR-6', { screenId: 'sA' }).map((t) => t.key)).toEqual(['node:a6', 'node:b6']);
  });
});
