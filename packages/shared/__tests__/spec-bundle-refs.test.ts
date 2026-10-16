import { describe, expect, it } from 'vitest';
import { buildSpecGraph, type SpecGraphInput, type SpecGraphNode } from '../spec-graph';
import { buildSpecBundleRefs, scrubSharedRefLabels } from '../spec-bundle-refs';

const exported = { include: true, specScope: 'node', anchorStatus: 'confirmed', status: 'review', hasBbox: true, hasDesign: true, hasSpec: true };
const draft = { ...exported, anchorStatus: 'suggested' };

function node(o: Partial<SpecGraphNode> & { id: string; screenId: string }): SpecGraphNode {
  return { badge: 1, itemName: { vi: `Mục ${o.id}`, en: `Item ${o.id}` }, specScope: 'node', itemStatus: 'review', inclusion: exported, logic: null, sharedSpecId: null, ...o };
}

const aLogic = { vi: 'Sang [@B5](spec:node/b5), theo [@CS-03 Múi giờ](spec:shared/cs), và [@cũ](spec:node/gone)', en: 'Go [@B5](spec:node/b5)' };
const data: SpecGraphInput = {
  languages: ['vi', 'en'],
  screens: [
    { id: 'sA', code: 'Ad_A', name: 'A', status: 'approved', hasDesign: true },
    { id: 'sB', code: 'Ad_B', name: 'B', status: 'approved', hasDesign: true },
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
    const refs = buildSpecBundleRefs({ graph, languages: ['vi', 'en'], audience: 'team', hrefFor, screenId: 'sA', texts: [aLogic], bundleNodeIds: ['a1'] })!;
    expect(refs.targets['node:b5']).toEqual({
      kind: 'node',
      label: { vi: 'Nút ·Ad_B · #5', en: 'Button ·Ad_B · #5' },
      broken: false,
      exported: true,
      screenId: 'sB',
      href: './Ad_B.html?item=b5',
    });
    expect(refs.targets['node:gone']).toEqual({ kind: 'node', label: { vi: 'cũ', en: 'cũ' }, broken: true, exported: false });
    expect(refs.targets['shared:cs']).toMatchObject({ kind: 'shared', label: { vi: 'Múi giờ ·CS-03', en: 'Múi giờ ·CS-03' }, sharedLogic: data.sharedSpecs[0].logic });
  });

  it('lists only exported sources as backlinks, expanding a shared-spec source to its consumers', () => {
    const refs = buildSpecBundleRefs({ graph, languages: ['vi', 'en'], audience: 'team', hrefFor, screenId: 'sA', texts: [aLogic], bundleNodeIds: ['a1'] })!;
    expect(refs.incoming['node:a1'].map((b) => b.from)).toEqual(['node:b8']); // b7 is a draft; the CS becomes b8
    expect(refs.incoming['node:a1'][0].context.vi).toContain('@A1');
    expect(refs.incoming['screen:sA'].map((b) => b.from)).toEqual(['node:b6']);
  });

  // Review Focus 4.
  it('never lets a CS code or name into a customer bundle', () => {
    const texts = [scrubSharedRefLabels(aLogic)];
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
    const scrubbed = texts.map(scrubSharedRefLabels);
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
