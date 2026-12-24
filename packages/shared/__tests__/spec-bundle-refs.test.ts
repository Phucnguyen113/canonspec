import { describe, expect, it } from 'vitest';
import { buildSpecGraph, type SpecGraphInput, type SpecGraphNode } from '../spec-graph';
import { buildSpecBundleRefs, scrubSharedRefLabels } from '../spec-bundle-refs';

const exported = { include: true, specScope: 'node', anchorStatus: 'confirmed', status: 'review', hasBbox: true, hasDesign: true, hasSpec: true };
const draft = { ...exported, anchorStatus: 'suggested' };

function node(o: Partial<SpecGraphNode> & { id: string; screenId: string }): SpecGraphNode {
  return { badge: 1, ruleNumber: null, itemName: { vi: `Mục ${o.id}`, en: `Item ${o.id}` }, specScope: 'node', itemStatus: 'review', inclusion: exported, logic: null, sharedSpecId: null, ...o };
}

const aLogic = { vi: 'Sang [@B5](spec:node/b5), theo [@CS-03 Múi giờ](spec:shared/cs), và [@cũ](spec:node/gone)', en: 'Go [@B5](spec:node/b5)' };
const data: SpecGraphInput = {
  languages: ['vi', 'en'],
  screens: [
    { id: 'sA', code: 'Ad_A', name: 'A', status: 'approved' },
    { id: 'sB', code: 'Ad_B', name: 'B', status: 'approved' },
  ],
  sections: [],
  designs: [],
  nodes: [
    node({ id: 'a1', screenId: 'sA', logic: aLogic }),
    node({ id: 'b5', screenId: 'sB', badge: 5, itemName: { vi: 'Nút', en: 'Button' } }),
    node({ id: 'b6', screenId: 'sB', badge: 6, logic: { vi: 'về [@A](spec:screen/sA)' } }),
    node({ id: 'b7', screenId: 'sB', badge: 7, inclusion: draft, logic: { vi: 'nháp [@A1](spec:node/a1)' } }),
    node({ id: 'b8', screenId: 'sB', badge: 8, sharedSpecId: 'cs' }),
  ],
  sharedSpecs: [{ id: 'cs', code: 'CS-03', name: 'Múi giờ', logic: { vi: 'Giờ JST, xem [@A1](spec:node/a1)' } }],
  flows: [],
  overview: null,
  actors: [],
};
const graph = buildSpecGraph(data);
const hrefFor = (t: { screenId?: string; id: string }) => (t.screenId === 'sB' ? `./Ad_B.html?item=${t.id}` : undefined);

describe('buildSpecBundleRefs', () => {
  it('resolves targets with per-language labels, hrefs and a broken fallback', () => {
    const refs = buildSpecBundleRefs({ graph, languages: ['vi', 'en'], audience: 'team', hrefFor, screenId: 'sA', texts: [{ key: 'node:a1', logic: aLogic }], bundleNodeIds: ['a1'] })!;
    expect(refs.targets['node:b5']).toEqual({
      kind: 'node',
      label: { vi: 'Nút ·Ad_B · #5', en: 'Button ·Ad_B · #5' },
      broken: false,
      exported: true,
      screenId: 'sB',
      href: './Ad_B.html?item=b5',
      name: { vi: 'Nút', en: 'Button' },
      code: 'Ad_B #5',
      screenName: 'B',
    });
    expect(refs.targets['node:gone']).toEqual({ kind: 'node', label: { vi: 'cũ', en: 'cũ' }, broken: true, exported: false });
    expect(refs.targets['shared:cs']).toMatchObject({ kind: 'shared', label: { vi: 'Múi giờ ·CS-03', en: 'Múi giờ ·CS-03' }, sharedLogic: data.sharedSpecs[0].logic });
  });

  it('lists only exported sources as backlinks, expanding a shared-spec source to its consumers', () => {
    const refs = buildSpecBundleRefs({ graph, languages: ['vi', 'en'], audience: 'team', hrefFor, screenId: 'sA', texts: [{ key: 'node:a1', logic: aLogic }], bundleNodeIds: ['a1'] })!;
    expect(refs.incoming['node:a1'].map((b) => b.from)).toEqual(['node:b8']); // b7 is a draft; the CS becomes b8
    expect(refs.incoming['node:a1'][0].context.vi).toContain('@A1');
    expect(refs.incoming['screen:sA'].map((b) => b.from)).toEqual(['node:b6']);
  });

  // Review Focus 4.
  it('never lets a CS code or name into a customer bundle', () => {
    const texts = [{ key: 'node:a1', logic: scrubSharedRefLabels(aLogic) }];
    const refs = buildSpecBundleRefs({ graph, languages: ['vi', 'en'], audience: 'customer', hrefFor, screenId: 'sA', texts, bundleNodeIds: ['a1'] });
    const file = JSON.stringify({ texts, refs });
    expect(file).not.toContain('CS-03');
    expect(file).not.toContain('Múi giờ');
    expect(refs!.targets['shared:cs'].label).toEqual({});
    expect(refs!.targets['shared:cs'].sharedLogic?.vi).toContain('Giờ JST');
  });

  it('returns undefined when there is nothing to carry', () => {
    // b6 has no incoming refs, nothing points at screen sB itself, and there is no text to resolve.
    expect(buildSpecBundleRefs({ graph, languages: ['vi'], audience: 'team', hrefFor, screenId: 'sB', texts: [], bundleNodeIds: ['b6'] })).toBeUndefined();
  });
});

describe('buildSpecBundleRefs: customer scrubbing of context and nested rules', () => {
  const leakData: SpecGraphInput = {
    ...data,
    nodes: [
      node({ id: 'a1', screenId: 'sA', logic: aLogic }),
      node({ id: 'b5', screenId: 'sB', badge: 5, itemName: { vi: 'Nút', en: 'Button' } }),
      node({ id: 'b6', screenId: 'sB', badge: 6, logic: { vi: 'theo [@CS-03 Múi giờ](spec:shared/cs) rồi về [@A](spec:screen/sA)' } }),
    ],
    sharedSpecs: [
      { id: 'cs', code: 'CS-03', name: 'Múi giờ', logic: { vi: 'Giờ JST, xem [@CS-07 Nội bộ khác](spec:shared/cs2)' } },
      { id: 'cs2', code: 'CS-07', name: 'Nội bộ khác', logic: { vi: 'quy tắc hai' } },
    ],
  };
  const leakGraph = buildSpecGraph(leakData);
  const run = (bundleNodeIds: string[], screenId: string, texts: Record<string, string>[]) => {
    const scrubbed = texts.map((t, i) => ({ key: `node:${bundleNodeIds[i] ?? 'x'}`, logic: scrubSharedRefLabels(t) }));
    const refs = buildSpecBundleRefs({ graph: leakGraph, languages: ['vi', 'en'], audience: 'customer', hrefFor, screenId, texts: scrubbed, bundleNodeIds });
    return { refs, file: JSON.stringify({ texts: scrubbed, refs }) };
  };

  it('scrubs a shared-spec label out of a backlink context', () => {
    const { refs, file } = run(['a1'], 'sA', [aLogic]);
    expect(refs!.incoming['screen:sA'].length).toBe(1);
    expect(refs!.incoming['screen:sA'][0].context.vi).toContain('@rule');
    for (const s of ['CS-03', 'Múi giờ', 'CS-07', 'Nội bộ khác']) expect(file).not.toContain(s);
  });

  it('scrubs a shared spec referenced from another shared spec rule', () => {
    const { refs, file } = run(['a1'], 'sA', [aLogic]);
    expect(refs!.targets['shared:cs2'].label).toEqual({});
    expect(refs!.targets['shared:cs'].sharedLogic?.vi).toContain('@rule');
    for (const s of ['CS-03', 'Múi giờ', 'CS-07', 'Nội bộ khác']) expect(file).not.toContain(s);
  });

  // One level, like a node peek: a shared spec met only inside another popover resolves (its
  // chip renders, plain) but carries no text, which the viewer would never show.
  it('gives a shared spec mentioned only inside another shared spec no popover text', () => {
    const { refs, file } = run(['a1'], 'sA', [aLogic]);
    expect(refs!.targets['shared:cs2']).toBeDefined();
    expect(refs!.targets['shared:cs2'].sharedLogic).toBeUndefined();
    expect(file).not.toContain('quy tắc hai');
  });
});

describe('scrubSharedRefLabels', () => {
  it('relabels only shared-spec refs', () => {
    expect(scrubSharedRefLabels({ vi: '[@CS-03 X](spec:shared/cs) [@B](spec:node/b)' })).toEqual({ vi: '[@rule](spec:shared/cs) [@B](spec:node/b)' });
  });
});

describe('buildSpecBundleRefs: flow sources', () => {
  // A backlink row reads its sentence from logicOf(source). For a flow the edge can come from a
  // step note, not only the purpose, so logicOf must carry both or the row ships without context.
  it('gives a step-note backlink a context sentence', () => {
    const flowData: SpecGraphInput = {
      ...data,
      flows: [
        {
          id: 'f1',
          code: 'FL-01',
          name: { vi: 'Đặt hàng', en: 'Order' },
          purpose: { vi: 'Mua hàng', en: 'Buy' },
          steps: [{ id: 'st1', note: { vi: 'Khách mở [@A](spec:screen/sA) để xem', en: 'Open [@A](spec:screen/sA) first' } }],
        },
      ],
    };
    const refs = buildSpecBundleRefs({ graph: buildSpecGraph(flowData), languages: ['vi', 'en'], audience: 'customer', hrefFor, screenId: 'sA', texts: [], bundleNodeIds: [] })!;
    const row = refs.incoming['screen:sA'].find((b) => b.from === 'flow:f1');
    expect(row).toBeDefined();
    expect(row!.context.vi).toContain('Khách mở');
    expect(row!.context.en).toContain('Open');
  });
});

describe('buildSpecBundleRefs: names, peek, outgoing', () => {
  const rule = { ...exported, specScope: 'screen', itemStatus: 'review' };
  const ruleData: SpecGraphInput = {
    ...data,
    nodes: [
      node({ id: 'A', screenId: 'sA', logic: { vi: 'x [@r6](spec:node/R6) y [@r2](spec:node/R2) z [@r6](spec:node/R6)' } }),
      node({ id: 'R6', screenId: 'sA', badge: 9, ruleNumber: 6, specScope: 'screen', itemStatus: 'review', inclusion: rule, itemName: { vi: 'Làm tròn', en: 'Rounding' }, logic: { vi: 'tính theo [@CS-03 Múi giờ](spec:shared/cs)' } }),
      node({ id: 'R2', screenId: 'sA', badge: 10, ruleNumber: 2, specScope: 'screen', itemStatus: 'draft', inclusion: { ...rule, status: 'draft' }, logic: { vi: 'bí mật nháp' } }),
      node({ id: 'b5', screenId: 'sB', badge: 5 }),
    ],
  };
  const g = buildSpecGraph(ruleData);
  const run = (audience: 'team' | 'customer') =>
    buildSpecBundleRefs({ graph: g, languages: ['vi', 'en'], audience, hrefFor, screenId: 'sA', texts: [{ key: 'node:A', logic: ruleData.nodes[0].logic as Record<string, string> }], bundleNodeIds: ['A', 'R6', 'R2'] })!;

  // Without R6 among the bundle's items, so the peek copy is carried (as for another screen's item).
  const runOutside = (audience: 'team' | 'customer') =>
    buildSpecBundleRefs({ graph: g, languages: ['vi', 'en'], audience, hrefFor, screenId: 'sA', texts: [{ key: 'node:A', logic: ruleData.nodes[0].logic as Record<string, string> }], bundleNodeIds: ['A'] })!;

  it('describes a same-screen rule: name, BR code, isRule, no screenName', () => {
    const t = run('team').targets['node:R6'];
    expect(t.name).toEqual({ vi: 'Làm tròn', en: 'Rounding' });
    expect(t.code).toBe('BR-6');
    expect(t.screenName).toBeUndefined();
    expect(t.isRule).toBe(true);
  });

  // The bundle already holds an in-bundle item's text (specs[id] / logic[i]); the viewer reads
  // it there (peekTextFor), so a copy would only double the file.
  it('carries no peek copy for an item of this bundle, and one for an item outside it', () => {
    expect(run('team').targets['node:R6'].peek).toBeUndefined();
    expect(run('customer').targets['node:R6'].peek).toBeUndefined();
    expect(runOutside('team').targets['node:R6'].peek?.vi).toContain('tính theo');
  });

  it('prefixes the screen code and names the screen for an item on another screen', () => {
    const refs = buildSpecBundleRefs({ graph: g, languages: ['vi'], audience: 'team', hrefFor, screenId: 'sA', texts: [{ key: 'node:A', logic: { vi: '[@b](spec:node/b5)' } }], bundleNodeIds: ['A'] })!;
    expect(refs.targets['node:b5']).toMatchObject({ code: 'Ad_B #5', screenName: 'B' });
    expect(refs.targets['node:b5'].isRule).toBeUndefined();
  });

  it('gives a draft rule no peek', () => {
    const t = run('customer').targets['node:R2'];
    expect(t.exported).toBe(false);
    expect(t.peek).toBeUndefined();
    expect(JSON.stringify(run('customer'))).not.toContain('bí mật nháp');
  });

  it('scrubs shared labels inside a customer peek, like sharedLogic', () => {
    const refs = runOutside('customer');
    expect(refs.targets['node:R6'].peek?.vi).toContain('@rule');
    expect(JSON.stringify(refs)).not.toContain('CS-03');
    expect(refs.targets['shared:cs']).toBeDefined(); // resolved from inside the peek
  });

  it('lists outgoing refs once each, in order of appearance', () => {
    const refs = run('team');
    expect(refs.outgoing?.['node:A']).toEqual(['node:R6', 'node:R2']);
  });

  it('lists what a card of the reading block mentions, under its own key', () => {
    const texts = [{ key: 'reading:off', logic: { vi: 'xem [@r6](spec:node/R6)' } }];
    const refs = buildSpecBundleRefs({ graph: g, languages: ['vi'], audience: 'team', hrefFor, screenId: 'sA', texts, bundleNodeIds: ['A'] })!;
    expect(refs.outgoing).toEqual({ 'reading:off': ['node:R6'] });
  });

  it('keeps a text with a non-node key out of outgoing', () => {
    const refs = buildSpecBundleRefs({ graph: g, languages: ['vi'], audience: 'team', hrefFor, screenId: 'sA', texts: [{ key: 'overview', logic: { vi: '[@b](spec:node/b5)' } }], bundleNodeIds: ['A'] })!;
    expect(refs.outgoing ?? {}).toEqual({});
  });
});

describe('buildSpecBundleRefs: peek is one level', () => {
  const chain: SpecGraphInput = {
    ...data,
    nodes: [
      node({ id: 'A', screenId: 'sA', logic: { vi: 'qua [@B](spec:node/B)' } }),
      node({ id: 'B', screenId: 'sB', badge: 2, logic: { vi: 'rồi [@C](spec:node/C)' } }),
      node({ id: 'C', screenId: 'sB', badge: 3, itemName: { vi: 'Cuối' }, logic: { vi: 'văn bản bí mật của C' } }),
    ],
  };
  const g = buildSpecGraph(chain);
  const run = (audience: 'team' | 'customer') =>
    buildSpecBundleRefs({ graph: g, languages: ['vi'], audience, hrefFor, screenId: 'sA', texts: [{ key: 'node:A', logic: { vi: 'qua [@B](spec:node/B)' } }], bundleNodeIds: ['A'] })!;

  it('peeks a directly referenced node but only resolves refs inside the peek', () => {
    const refs = run('customer');
    expect(refs.targets['node:B'].peek?.vi).toContain('rồi');
    expect(refs.targets['node:C']).toMatchObject({ name: { vi: 'Cuối' }, code: 'Ad_B #3' });
    expect(refs.targets['node:C'].peek).toBeUndefined();
    expect(JSON.stringify(refs)).not.toContain('văn bản bí mật của C');
  });

  it('does not make a peeked target an outgoing key', () => {
    expect(Object.keys(run('team').outgoing ?? {})).toEqual(['node:A']);
  });
});
