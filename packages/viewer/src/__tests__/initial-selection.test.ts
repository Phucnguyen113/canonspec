import { describe, expect, it } from 'vitest';
import type { SpecBundle } from '@screen-spec/shared';
import { resolveInitialSelection } from '../initial-selection';

function bundle(overrides: Partial<SpecBundle> = {}): SpecBundle {
  return {
    screen: { id: 's', name: 'S', meta: {} },
    designs: [
      { id: 'd1', label: 'Main', imageUrl: '/1.png', width: 100, height: 100, order: 0 },
      { id: 'd2', label: 'Popup', imageUrl: '/2.png', width: 100, height: 100, order: 1 },
    ],
    sections: [],
    nodes: [
      { id: 'n-popup', bbox: { x: 0, y: 0, w: 0.1, h: 0.1 }, designId: 'd2', zOrder: 1, badge: 1, itemType: 'Text', name: { vi: 'a', en: 'a', ja: 'a' } },
    ],
    specs: {},
    logic: [{ id: 'l1', badge: 2, name: { vi: 'b', en: 'b', ja: 'b' }, logic: { vi: 'x', en: 'x', ja: 'x' } }],
    languages: [{ code: 'vi', label: 'Tiếng Việt' }],
    lang: 'vi',
    chrome: 'en',
    mode: 'explore',
    ...overrides,
  } as SpecBundle;
}

describe('resolveInitialSelection', () => {
  it('selects a design item on its own design, not the first one', () => {
    expect(resolveInitialSelection(bundle(), 'n-popup')).toEqual({ kind: 'node', designId: 'd2', nodeId: 'n-popup' });
  });

  it('selects a business-logic item in the logic panel', () => {
    expect(resolveInitialSelection(bundle(), 'l1')).toEqual({ kind: 'logic', nodeId: 'l1' });
  });

  it('returns null for an id not in the bundle', () => {
    expect(resolveInitialSelection(bundle(), 'deleted-or-other-screen')).toBeNull();
  });

  it('returns null when no id is given', () => {
    expect(resolveInitialSelection(bundle(), undefined)).toBeNull();
    expect(resolveInitialSelection(bundle(), '')).toBeNull();
  });

  it('returns null when the item points at a design the bundle does not carry', () => {
    expect(resolveInitialSelection(bundle({ designs: [] }), 'n-popup')).toBeNull();
  });

  it('treats a bundle without a logic key like one with none', () => {
    expect(resolveInitialSelection(bundle({ logic: undefined }), 'l1')).toBeNull();
  });
});
