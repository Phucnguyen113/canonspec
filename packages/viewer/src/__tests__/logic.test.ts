import { describe, expect, it } from 'vitest';
import type { SpecBundle, SpecLogicItem } from '@canonspec/shared';
import { logicCodeLabel, logicItemName, logicItemText, selectLogicItems } from '../logic';

function bundle(logic?: SpecLogicItem[]): SpecBundle {
  return {
    screen: { id: 's', name: 'S', meta: {} },
    designs: [],
    sections: [],
    nodes: [],
    specs: {},
    ...(logic ? { logic } : {}),
    languages: [
      { code: 'vi', label: 'Tiếng Việt' },
      { code: 'en', label: 'English' },
      { code: 'ja', label: '日本語' },
    ],
    lang: 'vi',
    chrome: 'en',
    mode: 'explore',
  };
}

function item(overrides: Partial<SpecLogicItem> = {}): SpecLogicItem {
  return {
    id: 'l1',
    badge: 1,
    name: { vi: 'Múi giờ', en: 'Timezone', ja: 'タイムゾーン' },
    logic: { vi: 'giờ Nhật', en: 'JST', ja: 'JST' },
    ...overrides,
  };
}

describe('selectLogicItems', () => {
  // An older export's bundle has no `logic` key at all; the panel must treat that exactly
  // like a screen that has none, not throw.
  it('returns an empty list when the bundle predates the field', () => {
    expect(selectLogicItems(bundle())).toEqual([]);
  });

  it('sorts by badge, since buildBundle orders by the DB badge column and callers may not', () => {
    const items = selectLogicItems(bundle([item({ id: 'b', badge: 26 }), item({ id: 'a', badge: 2 })]));
    expect(items.map((i) => i.badge)).toEqual([2, 26]);
  });

  it('sorts by ruleNumber when present', () => {
    const items = selectLogicItems(bundle([item({ id: 'b', badge: 2, ruleNumber: 9 }), item({ id: 'a', badge: 26, ruleNumber: 3 })]));
    expect(items.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('does not mutate the bundle it was handed', () => {
    const b = bundle([item({ id: 'b', badge: 26 }), item({ id: 'a', badge: 2 })]);
    selectLogicItems(b);
    expect(b.logic?.map((i) => i.id)).toEqual(['b', 'a']);
  });
});

describe('logicCodeLabel', () => {
  it('shows BR-n from ruleNumber, not the badge', () => {
    expect(logicCodeLabel(item({ ruleNumber: 6, badge: 37 }))).toBe('BR-6');
  });

  it('falls back to BL-badge only for an old bundle without ruleNumber', () => {
    expect(logicCodeLabel(item({ badge: 37 }))).toBe('BL-37');
    expect(logicCodeLabel(item({ ruleNumber: 6, badge: 37, externalKey: 'UI-6' }))).toBe('UI-6');
  });
});

describe('logicItemName / logicItemText', () => {
  it('reads the requested locale', () => {
    expect(logicItemName(item(), 'ja')).toBe('タイムゾーン');
    expect(logicItemText(item(), 'en')).toBe('JST');
  });

  // No cross-locale fallback anywhere: the rest of the viewer renders name[lang] raw, and a
  // lone fallback here would silently mix languages in a customer's artifact. A gap shows as
  // a gap -- never as another locale's text, and never as the item's internal id.
  it('returns empty for a locale gap in the name rather than borrowing another locale', () => {
    expect(logicItemName(item({ name: { vi: '  ', en: 'Timezone', ja: '' } }), 'vi')).toBe('');
    expect(logicItemName(item({ name: { vi: '', en: '', ja: '' } }), 'vi')).toBe('');
  });

  it('returns empty text for a locale gap, so the panel renders its placeholder', () => {
    expect(logicItemText(item({ logic: { vi: '', en: 'JST', ja: '' } }), 'vi')).toBe('');
  });
});
