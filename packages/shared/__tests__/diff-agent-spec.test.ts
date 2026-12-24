import { describe, expect, it } from 'vitest';
import { diffAgentSpecInputs, renderAgentSpecDiffMarkdown, type AgentSpecContent, type DiffScreenSpecResult } from '../diff-agent-spec';
import type { AgentSpecItem } from '../render-agent-spec';

function it_(id: string, badge: number, overrides: Partial<AgentSpecItem> = {}): AgentSpecItem {
  return {
    id,
    badge,
    itemType: 'Text',
    name: { vi: `Ten ${id}`, en: `Name ${id}` },
    sectionId: 'sec-1',
    designId: 'design-1',
    anchorStatus: 'confirmed',
    status: 'draft',
    bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    spec: { required: true, min: '1', max: '10', logic: { vi: `Logic vi ${id}`, en: `Logic en ${id}` } },
    ...overrides,
  };
}

function makeBase(): AgentSpecContent {
  return {
    project: { id: 'p', name: 'P', languages: ['vi', 'en'], primaryLanguage: 'vi' },
    screen: { id: 's', screenCode: 'SCR-01', name: 'Login', description: 'desc', status: 'draft' },
    designs: [{ id: 'design-1', label: 'Default', width: 375, height: 812, order: 0 }],
    sections: [
      { id: 'sec-1', code: 'S1', name: { vi: 'Muc 1', en: 'Section 1' }, order: 0 },
      { id: 'sec-2', code: 'S2', name: { vi: 'Muc 2', en: 'Section 2' }, order: 1 },
    ],
    items: [it_('a', 1), it_('b', 2, { sectionId: 'sec-2' }), it_('c', 3)],
  };
}

const diff = (a: AgentSpecContent, b: AgentSpecContent, l = 'vi') => diffAgentSpecInputs(a, b, l);
const withItem = (c: AgentSpecContent, id: string, patch: (i: AgentSpecItem) => AgentSpecItem): AgentSpecContent => ({
  ...c,
  items: c.items.map((i) => (i.id === id ? patch(i) : i)),
});

describe('diffAgentSpecInputs', () => {
  it('identical inputs -> empty', () => {
    const base = makeBase();
    const d = diff(base, base);
    expect(d.empty).toBe(true);
    expect(d.screen).toEqual([]);
    expect(d.sections).toEqual({ added: [], removed: [], changed: [] });
    expect(d.designs).toEqual({ added: [], removed: [] });
    expect(d.items).toEqual({ addedIds: [], removed: [], changed: [] });
    expect(d.counts).toEqual({ added: 0, removed: 0, changed: 0 });
  });

  it('array order does not matter', () => {
    const base = makeBase();
    const shuffled = { ...base, items: [...base.items].reverse(), sections: [...base.sections].reverse() };
    expect(diff(base, shuffled).empty).toBe(true);
  });

  it('added and removed items', () => {
    const base = makeBase();
    const after = { ...base, items: [...base.items.filter((i) => i.id !== 'c'), it_('new', 4)] };
    const d = diff(base, after);
    expect(d.items.addedIds).toEqual(['new']);
    expect(d.items.removed).toEqual([{ id: 'c', badge: 3, name: 'Ten c', sectionId: 'sec-1' }]);
    expect(d.counts).toEqual({ added: 1, removed: 1, changed: 0 });
    expect(d.empty).toBe(false);
  });

  it('moved section and badge is one change', () => {
    const base = makeBase();
    const after = withItem(base, 'a', (i) => ({ ...i, sectionId: 'sec-2', badge: 5 }));
    const d = diff(base, after);
    expect(d.items.addedIds).toEqual([]);
    expect(d.items.removed).toEqual([]);
    expect(d.items.changed).toHaveLength(1);
    expect(d.items.changed[0].fields).toContainEqual({ field: 'sectionId', before: 'sec-1', after: 'sec-2' });
    expect(d.items.changed[0].fields).toContainEqual({ field: 'badge', before: 1, after: 5 });
    expect(d.counts.changed).toBe(1);
  });

  it('scalar spec fields', () => {
    const base = makeBase();
    const after = withItem(base, 'a', (i) => ({ ...i, spec: { ...i.spec!, required: false, max: '99' } }));
    const fields = diff(base, after).items.changed[0].fields;
    expect(fields).toContainEqual({ field: 'spec.required', before: true, after: false });
    expect(fields).toContainEqual({ field: 'spec.max', before: '10', after: '99' });
    expect(fields).toHaveLength(2);
  });

  it('logic resolved by locale', () => {
    const base = makeBase();
    const after = withItem(base, 'a', (i) => ({ ...i, spec: { ...i.spec!, logic: { ...i.spec!.logic, vi: 'moi' } } }));
    expect(diff(base, after).items.changed[0].fields).toEqual([{ field: 'spec.logic', before: 'Logic vi a', after: 'moi' }]);
  });

  it('change only in another language is empty', () => {
    const base = makeBase();
    const after = withItem(base, 'a', (i) => ({ ...i, spec: { ...i.spec!, logic: { ...i.spec!.logic, en: 'changed' } } }));
    const d = diff(base, after, 'vi');
    expect(d.empty).toBe(true);
    expect(d.items.changed).toEqual([]);
  });

  it('locale fallback reports change', () => {
    const base = withItem(makeBase(), 'a', (i) => ({ ...i, spec: { ...i.spec!, logic: { en: 'old' } } }));
    const after = withItem(base, 'a', (i) => ({ ...i, spec: { ...i.spec!, logic: { en: 'new' } } }));
    expect(diff(base, after, 'vi').items.changed[0].fields).toEqual([{ field: 'spec.logic', before: 'old', after: 'new' }]);
  });

  it('spec added and removed', () => {
    const base = withItem(makeBase(), 'a', (i) => ({ ...i, spec: undefined }));
    const after = makeBase();
    expect(diff(base, after).items.changed[0].fields).toEqual([
      { field: 'spec', before: null, after: { required: true, min: '1', max: '10', logic: 'Logic vi a' } },
    ]);
    expect(diff(after, base).items.changed[0].fields).toEqual([
      { field: 'spec', before: { required: true, min: '1', max: '10', logic: 'Logic vi a' }, after: null },
    ]);
  });

  it('bbox and anchor', () => {
    const base = makeBase();
    const after = withItem(base, 'a', (i) => ({ ...i, bbox: { x: 0.5, y: 0.2, w: 0.3, h: 0.4 }, anchorStatus: 'stale' }));
    const fields = diff(base, after).items.changed[0].fields;
    expect(fields).toContainEqual({ field: 'bbox', before: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }, after: { x: 0.5, y: 0.2, w: 0.3, h: 0.4 } });
    expect(fields).toContainEqual({ field: 'anchorStatus', before: 'confirmed', after: 'stale' });
  });

  it('bbox key order does not matter', () => {
    const base = makeBase();
    const after = withItem(base, 'a', (i) => ({ ...i, bbox: { h: 0.4, w: 0.3, x: 0.1, y: 0.2 } }));
    expect(diff(base, after).empty).toBe(true);
  });

  it('screen fields', () => {
    const base = makeBase();
    const after = { ...base, screen: { ...base.screen, status: 'approved' } };
    expect(diff(base, after).screen).toEqual([{ field: 'status', before: 'draft', after: 'approved' }]);
  });

  it('sections added, removed, renamed, reordered', () => {
    const base = makeBase();
    const after: AgentSpecContent = {
      ...base,
      sections: [
        { id: 'sec-1', code: 'S1', name: { vi: 'Moi', en: 'Section 1' }, order: 3 },
        { id: 'sec-3', code: 'S3', name: { vi: 'Muc 3', en: 'Section 3' }, order: 2 },
      ],
    };
    const d = diff(base, after).sections;
    expect(d.added).toEqual([{ id: 'sec-3', code: 'S3', name: 'Muc 3' }]);
    expect(d.removed).toEqual([{ id: 'sec-2', code: 'S2', name: 'Muc 2' }]);
    expect(d.changed).toEqual([
      {
        id: 'sec-1',
        code: 'S1',
        name: 'Moi',
        fields: [
          { field: 'name', before: 'Muc 1', after: 'Moi' },
          { field: 'order', before: 0, after: 3 },
        ],
      },
    ]);
  });

  it('designs added and removed', () => {
    const base = makeBase();
    const after = { ...base, designs: [{ id: 'design-2', label: 'Dark', width: 1, height: 1, order: 1 }] };
    const d = diff(base, after).designs;
    expect(d.added).toEqual([{ id: 'design-2', label: 'Dark' }]);
    expect(d.removed).toEqual([{ id: 'design-1', label: 'Default' }]);
  });
});

describe('renderAgentSpecDiffMarkdown', () => {
  const baseline = { fingerprint: 'abc', createdAt: '2026-11-13T00:00:00.000Z', pinned: false };
  const empty: DiffScreenSpecResult = {
    baseline,
    currentFingerprint: 'def',
    unchanged: false,
    screen: [],
    sections: { added: [], removed: [], changed: [] },
    designs: { added: [], removed: [] },
    items: { added: [], removed: [], changed: [] },
    counts: { added: 0, removed: 0, changed: 0 },
  };
  const screen = { screenCode: 'SCR-01', name: 'Login' };

  it('empty result says No changes and prints the note', () => {
    const md = renderAgentSpecDiffMarkdown({ ...empty, note: 'only other languages' }, screen);
    expect(md).toContain('No changes');
    expect(md).toContain('only other languages');
    expect(md).not.toContain('## Added');
  });

  it('renders added, removed and changed', () => {
    const added = {
      id: 'n', badge: 4, itemType: 'Text', name: 'Ten n', status: 'draft', anchorStatus: 'none', url: 'http://x/n',
      sectionId: 'sec-1', spec: { required: true, min: '1', max: '10', logic: 'added logic' },
    } as never;
    const md = renderAgentSpecDiffMarkdown(
      {
        ...empty,
        items: {
          added: [added],
          removed: [{ id: 'c', badge: 3, name: 'Ten c' }],
          changed: [
            {
              id: 'a',
              badge: 1,
              name: 'Ten a',
              url: 'http://x/a',
              fields: [
                { field: 'status', before: 'draft', after: 'review' },
                { field: 'spec.logic', before: 'old logic', after: 'new logic' },
              ],
            },
          ],
        },
        counts: { added: 1, removed: 1, changed: 1 },
      },
      screen,
    );
    expect(md).toContain('## Added');
    expect(md).toContain('- Required: yes');
    expect(md).toContain('- Min: 1');
    expect(md).toContain('- Max: 10');
    expect(md).toContain('added logic');
    expect(md).toContain('## Removed');
    expect(md).toContain('## Changed');
    expect(md).toContain('- status: draft → review');
    expect(md).toContain('Before:\n```\nold logic\n```');
    expect(md).toContain('After:\n```\nnew logic\n```');
  });
});

describe('original IDs in the diff (final review M6)', () => {
  const keyedBase = (): AgentSpecContent => ({ ...makeBase(), items: [it_('a', 1, { externalKey: 'B6' }), it_('b', 2), it_('c', 3, { externalKey: 'C1' })] });
  it('changed and removed items carry `code` when keyed, and the Markdown titles use it', () => {
    const base = keyedBase();
    const after = { ...base, items: withItem(base, 'a', (i) => ({ ...i, itemType: 'Button' })).items.filter((i) => i.id !== 'c') };
    const d = diff(base, after);
    expect(d.items.changed[0]).toMatchObject({ id: 'a', code: 'B6' });
    expect(d.items.removed[0]).toMatchObject({ id: 'c', code: 'C1' });
    const result: DiffScreenSpecResult = {
      baseline: { fingerprint: 'f0', createdAt: 't', pinned: false },
      currentFingerprint: 'f1',
      unchanged: false,
      screen: [],
      sections: d.sections,
      designs: d.designs,
      items: { added: [{ id: 'n', badge: 9, code: 'D2', itemType: 'Text', name: 'New', anchorStatus: 'none', status: 'draft' }], removed: d.items.removed, changed: d.items.changed },
      counts: d.counts,
    };
    const md = renderAgentSpecDiffMarkdown(result, { screenCode: 'SCR-01', name: 'Login' });
    expect(md).toContain('### B6 Ten a');
    expect(md).toContain('- C1 Ten c (c)');
    expect(md).toContain('### D2 Text — New');
    expect(md).not.toContain('#1 ');
  });
  it('an unkeyed item keeps #badge and no `code`', () => {
    const base = makeBase();
    const d = diff(base, withItem(base, 'a', (i) => ({ ...i, itemType: 'Button' })));
    expect(d.items.changed[0]).not.toHaveProperty('code');
  });
});

describe('reading layer facts and spec gap in the diff', () => {
  it('a written, changed or cleared facts / gaps is a change, resolved by locale like logic', () => {
    const base = makeBase();
    const written = withItem(base, 'a', (i) => ({ ...i, spec: { ...i.spec!, facts: { vi: 'f1' }, gaps: { vi: 'g1' } } }));
    expect(diff(base, written).items.changed[0].fields).toEqual([
      { field: 'spec.facts', before: '', after: 'f1' },
      { field: 'spec.gaps', before: '', after: 'g1' },
    ]);
    const changed = withItem(written, 'a', (i) => ({ ...i, spec: { ...i.spec!, facts: { vi: 'f2' }, gaps: undefined } }));
    expect(diff(written, changed).items.changed[0].fields).toEqual([
      { field: 'spec.facts', before: 'f1', after: 'f2' },
      { field: 'spec.gaps', before: 'g1', after: '' },
    ]);
    const otherLanguage = withItem(written, 'a', (i) => ({ ...i, spec: { ...i.spec!, facts: { vi: 'f1', en: 'x' } } }));
    expect(diff(written, otherLanguage).empty).toBe(true);
  });

  it('a spec added with facts shows them; the Markdown prints facts and gaps as blocks', () => {
    const base = withItem(makeBase(), 'a', (i) => ({ ...i, spec: undefined }));
    const after = withItem(makeBase(), 'a', (i) => ({ ...i, spec: { ...i.spec!, facts: { vi: 'f1' } } }));
    const d = diff(base, after);
    expect(d.items.changed[0].fields).toEqual([
      { field: 'spec', before: null, after: { required: true, min: '1', max: '10', logic: 'Logic vi a', facts: 'f1' } },
    ]);
    const changed = diff(after, withItem(after, 'a', (i) => ({ ...i, spec: { ...i.spec!, facts: { vi: 'f2' } } })));
    const result: DiffScreenSpecResult = {
      baseline: { fingerprint: 'f0', createdAt: 't', pinned: false },
      currentFingerprint: 'f1',
      unchanged: false,
      screen: [],
      sections: changed.sections,
      designs: changed.designs,
      items: {
        added: [{ id: 'n', badge: 9, itemType: 'Text', name: 'New', anchorStatus: 'none', status: 'draft', spec: { required: false, logic: 'L', facts: 'nf', gaps: 'ng' } }],
        removed: [],
        changed: changed.items.changed,
      },
      counts: changed.counts,
    };
    const md = renderAgentSpecDiffMarkdown(result, { screenCode: 'SCR-01', name: 'Login' });
    expect(md).toContain('Logic:\n\nL\n\nFacts:\n\nnf\n\nSpec gap:\n\nng');
    expect(md).toContain('- spec.facts:\n\nBefore:\n```\nf1\n```\n\nAfter:\n```\nf2\n```');
  });
});
