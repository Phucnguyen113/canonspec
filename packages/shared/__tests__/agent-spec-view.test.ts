import { describe, expect, it } from 'vitest';
import type { Loc } from '../specbundle.schema';
import type { AgentSpecInput, AgentSpecItem, AgentSpecJsonItem } from '../render-agent-spec';
import { resolveAgentSpecView, toOutlineItem } from '../agent-spec-view';

const loc = (t: string): Loc => ({ vi: t, en: t, ja: t });

function item(overrides: Partial<AgentSpecItem>): AgentSpecItem {
  return { id: 'n', badge: 1, itemType: 'Text', name: loc('Item'), anchorStatus: 'confirmed', status: 'draft', ...overrides };
}

const input: AgentSpecInput = {
  project: { id: 'p', name: 'P', languages: ['vi', 'en', 'ja'], primaryLanguage: 'vi' },
  screen: { id: 's', screenCode: 'SCR', name: 'Screen', status: 'draft' },
  designs: [],
  sections: [
    { id: 'sec-a', code: 'S1', name: loc('Header'), order: 0 },
    { id: 'sec-b', code: 'S2', name: loc('Body'), order: 1 },
  ],
  items: [
    item({ id: 'a1', badge: 1, sectionId: 'sec-a' }),
    item({ id: 'a2', badge: 2, sectionId: 'sec-a' }),
    item({ id: 'b7', badge: 7, sectionId: 'sec-b' }),
    item({ id: 'b12', badge: 12, sectionId: 'sec-b' }),
    item({ id: 't4a', badge: 4 }),
    item({ id: 't4b', badge: 4 }),
  ],
  generatedAt: 'now',
  contentFingerprint: 'fp',
};

const ids = (r: ReturnType<typeof resolveAgentSpecView>) => {
  if (!r.ok) throw new Error(r.error);
  return r.view.itemIds ? [...r.view.itemIds].sort() : null;
};

describe('resolveAgentSpecView', () => {
  it('no filters → itemIds null', () => {
    expect(ids(resolveAgentSpecView(input, {}, 'en'))).toBeNull();
    const r = resolveAgentSpecView(input, { outline: true }, 'en');
    expect(r).toEqual({ ok: true, view: { itemIds: null, outline: true } });
  });

  it('sections by id or code', () => {
    expect(ids(resolveAgentSpecView(input, { sections: ['S1'] }, 'en'))).toEqual(['a1', 'a2']);
    expect(ids(resolveAgentSpecView(input, { sections: ['sec-a'] }, 'en'))).toEqual(['a1', 'a2']);
  });

  it('union of sections and items', () => {
    expect(ids(resolveAgentSpecView(input, { sections: ['S1'], items: [7] }, 'en'))).toEqual(['a1', 'a2', 'b7']);
  });

  it('item by node id', () => {
    expect(ids(resolveAgentSpecView(input, { items: ['b7'] }, 'en'))).toEqual(['b7']);
  });

  it('item by numeric badge', () => {
    expect(ids(resolveAgentSpecView(input, { items: [12] }, 'en'))).toEqual(['b12']);
  });

  it('item by numeric string "12"', () => {
    expect(ids(resolveAgentSpecView(input, { items: ['12'] }, 'en'))).toEqual(['b12']);
  });

  it('rule code BR-n selects the screen-scope item with that ruleNumber', () => {
    const withRules: AgentSpecInput = {
      ...input,
      items: [
        ...input.items,
        item({ id: 'r3', badge: 9, specScope: 'screen', ruleNumber: 3 }),
        item({ id: 'r5', badge: 3, specScope: 'screen', ruleNumber: 5 }),
      ],
    };
    expect(ids(resolveAgentSpecView(withRules, { items: ['BR-3'] }, 'en'))).toEqual(['r3']);
    expect(ids(resolveAgentSpecView(withRules, { items: ['br 5', 'a1'] }, 'en'))).toEqual(['a1', 'r5']);
    expect(resolveAgentSpecView(withRules, { items: ['BR-99'] }, 'en').ok).toBe(false);
  });

  it('tied badges select every item with that badge', () => {
    expect(ids(resolveAgentSpecView(input, { items: [4] }, 'en'))).toEqual(['t4a', 't4b']);
  });

  it('unknown section lists the available ones', () => {
    const r = resolveAgentSpecView(input, { sections: ['S9'] }, 'en');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('S9');
      expect(r.error).toContain('S1 (Header)');
      expect(r.error).toContain('S2 (Body)');
    }
  });

  it('unknown item points at outline: true', () => {
    const r = resolveAgentSpecView(input, { items: [999] }, 'en');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('999');
      expect(r.error).toContain('outline: true');
    }
  });
});

describe('toOutlineItem', () => {
  it('drops heavy fields and reports hasSpec', () => {
    const full: AgentSpecJsonItem & { url?: string } = {
      id: 'x', badge: 3, itemType: 'Button', name: 'Go', anchorStatus: 'confirmed', status: 'draft',
      designId: 'd', figmaNodeId: 'f', bbox: { x: 0, y: 0, w: 1, h: 1 },
      spec: { required: true, logic: 'l' }, url: 'http://u',
      references: [], referencedBy: [],
    } as AgentSpecJsonItem & { url?: string };
    const out = toOutlineItem(full);
    for (const k of ['spec', 'bbox', 'designId', 'figmaNodeId', 'references', 'referencedBy']) expect(out).not.toHaveProperty(k);
    expect(out).toMatchObject({ id: 'x', badge: 3, hasSpec: true, url: 'http://u' });
    const { spec: _s, ...noSpec } = full;
    expect(toOutlineItem(noSpec).hasSpec).toBe(false);
  });
});

describe('resolveAgentSpecView with original IDs', () => {
  const keyed: AgentSpecInput = {
    ...input,
    items: [
      item({ id: 'k', badge: 9, specScope: 'screen', ruleNumber: 5, externalKey: 'BR-3' }),
      item({ id: 'u', badge: 10, specScope: 'screen', ruleNumber: 6 }),
      item({ id: 'ui', badge: 11, externalKey: 'UI-6' }),
    ],
  };
  it('finds an item by its original ID, case-insensitively', () => {
    expect(ids(resolveAgentSpecView(keyed, { items: ['BR-3'] }, 'en'))).toEqual(['k']);
    expect(ids(resolveAgentSpecView(keyed, { items: ['ui-6'] }, 'en'))).toEqual(['ui']);
  });
  it('does not reach a keyed item by its generated number or badge', () => {
    expect(resolveAgentSpecView(keyed, { items: ['BR-5'] }, 'en').ok).toBe(false);
    expect(resolveAgentSpecView(keyed, { items: [9] }, 'en').ok).toBe(false);
  });
  it('still resolves unkeyed rules by number', () => {
    expect(ids(resolveAgentSpecView(keyed, { items: ['BR-6'] }, 'en'))).toEqual(['u']);
  });
});

describe('keyed items in JSON views (final review I4)', () => {
  const keyed: AgentSpecInput = { ...input, items: [item({ id: 'k', badge: 12, externalKey: 'B6' }), item({ id: 'u', badge: 13 })] };
  it('the outline carries `code` only for a keyed item', () => {
    const base = { id: 'k', badge: 12, itemType: 'Text', name: 'n', anchorStatus: 'confirmed', status: 'draft' } as AgentSpecJsonItem;
    expect(toOutlineItem({ ...base, code: 'B6' })).toMatchObject({ code: 'B6' });
    expect(toOutlineItem(base)).not.toHaveProperty('code');
  });
  it('asking a keyed item by its badge names the code to pass', () => {
    const r = resolveAgentSpecView(keyed, { items: [12] }, 'en');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('"B6"');
      expect(r.error).toMatch(/code/);
    }
    expect(ids(resolveAgentSpecView(keyed, { items: ['B6'] }, 'en'))).toEqual(['k']);
    expect(ids(resolveAgentSpecView(keyed, { items: [13] }, 'en'))).toEqual(['u']);
  });
});
