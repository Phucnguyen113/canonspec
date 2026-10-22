import { describe, expect, it } from 'vitest';
import type { SpecBundle, SpecBundleRefs } from '@screen-spec/shared';
import { backlinksFor, locPick, peekTextFor, refAction, refChipLabel, refTargetOf } from '../refs';

function bundle(refs?: SpecBundleRefs): SpecBundle {
  return {
    screen: { id: 'sA', name: 'A', meta: {} },
    designs: [],
    sections: [],
    nodes: [],
    specs: {},
    ...(refs ? { refs } : {}),
    languages: [{ code: 'vi', label: 'Tiếng Việt' }],
    lang: 'vi',
    chrome: 'vi',
    mode: 'explore',
  };
}

const refs: SpecBundleRefs = {
  targets: {
    'node:a2': { kind: 'node', label: { vi: 'Ad_A · #2 Huỷ' }, broken: false, exported: true, screenId: 'sA' },
    'node:b5': { kind: 'node', label: { vi: 'Ad_B · #5 Nút' }, broken: false, exported: true, screenId: 'sB', href: './Ad_B.html?item=b5' },
    'node:gone': { kind: 'node', label: { vi: 'cũ' }, broken: true, exported: false },
    'shared:cs': { kind: 'shared', label: {}, broken: false, exported: false, sharedLogic: { vi: 'giờ JST' } },
  },
  incoming: { 'node:a1': [{ from: 'node:b6', label: { vi: 'Ad_B · #6' }, context: { vi: 'về @A' } }] },
};

describe('viewer refs', () => {
  it('finds a target and labels it, falling back to the stored label or the neutral shared label', () => {
    const b = bundle(refs);
    expect(refChipLabel(refTargetOf(b, 'node', 'b5'), 'x', 'vi', 'Quy tắc chung')).toBe('Ad_B · #5 Nút');
    expect(refChipLabel(refTargetOf(b, 'shared', 'cs'), 'rule', 'vi', 'Quy tắc chung')).toBe('Quy tắc chung');
    expect(refChipLabel(undefined, 'stored', 'vi', 'Quy tắc chung')).toBe('stored');
  });

  it('selects a same-screen item in place, follows an href, opens a CS popover, and does nothing for a broken ref', () => {
    const b = bundle(refs);
    const act = (kind: 'node' | 'shared', id: string) => refAction(refTargetOf(b, kind, id), id, 'sA', peekTextFor(b, refTargetOf(b, kind, id), id));
    expect(act('node', 'a2')).toEqual({ type: 'select', nodeId: 'a2' });
    expect(act('node', 'b5')).toEqual({ type: 'href', href: './Ad_B.html?item=b5' });
    expect(act('shared', 'cs')).toEqual({ type: 'peek', follow: { type: 'none' } });
    expect(act('node', 'gone')).toEqual({ type: 'none' });
    expect(refAction(undefined, 'x', 'sA', undefined)).toEqual({ type: 'none' });
  });

  it('peeks when a node target carries peek text, keeping the old behaviour as follow', () => {
    const b = bundle({
      targets: {
        'node:a2': { ...refs.targets['node:a2'], peek: { vi: 'nội dung' } },
        'node:b5': { ...refs.targets['node:b5'], peek: { vi: 'nội dung' } },
      },
      incoming: {},
    });
    const act = (id: string) => refAction(refTargetOf(b, 'node', id), id, 'sA', peekTextFor(b, refTargetOf(b, 'node', id), id));
    expect(act('a2')).toEqual({ type: 'peek', follow: { type: 'select', nodeId: 'a2' } });
    const other = act('b5');
    expect(other.type === 'peek' && other.follow.type).toBe('href');
  });

  it('reads backlinks, and treats a bundle without refs as having none', () => {
    expect(backlinksFor(bundle(refs), 'node:a1').map((b) => b.from)).toEqual(['node:b6']);
    expect(backlinksFor(bundle(), 'node:a1')).toEqual([]);
  });

  it('picks a language with a fallback to any written one', () => {
    expect(locPick({ en: 'x' }, 'vi')).toBe('x');
    expect(locPick({}, 'vi')).toBe('');
  });
});

import { refChipParts } from '../refs';
import type { SpecBundleRefTarget } from '@screen-spec/shared';

describe('refChipParts', () => {
  const base = { kind: 'node', label: { vi: 'Nhãn cũ' } } as unknown as SpecBundleRefTarget;
  const same = { ...base, name: { vi: 'Hạn thêm enterprise' }, code: 'BR-6' } as SpecBundleRefTarget;
  const other = { ...base, name: { vi: 'Nút xác nhận' }, code: 'Ad_JF_003 #5', screenName: 'Thông tin JF' } as SpecBundleRefTarget;
  it('same screen', () => {
    expect(refChipParts(same, 'x', 'vi', false, 'S')).toEqual({ name: 'Hạn thêm enterprise' });
    expect(refChipParts(same, 'x', 'vi', true, 'S')).toEqual({ name: 'Hạn thêm enterprise', tail: 'BR-6' });
  });
  it('other screen', () => {
    expect(refChipParts(other, 'x', 'vi', false, 'S')).toEqual({ name: 'Nút xác nhận — Thông tin JF' });
    expect(refChipParts(other, 'x', 'vi', true, 'S')).toEqual({ name: 'Nút xác nhận', tail: 'Ad_JF_003 #5' });
  });
  it('falls back to another language when name is blank', () => {
    const t = { ...same, name: { vi: ' ', en: 'Enterprise limit' } } as SpecBundleRefTarget;
    expect(refChipParts(t, 'x', 'vi', false, 'S')).toEqual({ name: 'Enterprise limit' });
  });
  it('old bundle without name uses the old label', () => {
    expect(refChipParts(base, 'x', 'vi', true, 'S')).toEqual({ name: 'Nhãn cũ' });
    expect(refChipParts(undefined, 'fb', 'vi', true, 'S')).toEqual({ name: 'fb' });
  });
});

import { actionAtDepth, MAX_PEEK_DEPTH } from '../refs';

describe('actionAtDepth (peek recursion guard)', () => {
  const peek = { type: 'peek', follow: { type: 'select', nodeId: 'a2' } } as const;
  it('keeps a peek at the top level', () => {
    expect(actionAtDepth(peek, 0)).toEqual(peek);
  });
  it('inside a peek body a chip is plain: the peek degrades to its follow action', () => {
    expect(MAX_PEEK_DEPTH).toBe(1);
    expect(actionAtDepth(peek, 1)).toEqual({ type: 'select', nodeId: 'a2' });
    expect(actionAtDepth({ type: 'peek', follow: { type: 'none' } }, 1)).toEqual({ type: 'none' });
    expect(actionAtDepth({ type: 'peek', follow: { type: 'href', href: './B.html' } }, 5)).toEqual({ type: 'href', href: './B.html' });
  });
  it('leaves non-peek actions alone at any depth', () => {
    expect(actionAtDepth({ type: 'href', href: './B.html' }, 1)).toEqual({ type: 'href', href: './B.html' });
    expect(actionAtDepth({ type: 'none' }, 0)).toEqual({ type: 'none' });
  });
  it('a self-referencing or mutually-referencing chain never yields a peek past the cap', () => {
    // A -> B -> A -> ...: every level below the top must be non-peek, so rendering terminates.
    expect(MAX_PEEK_DEPTH).toBe(1);
    for (let depth = 1; depth < 10; depth++) expect(actionAtDepth(peek, depth).type).not.toBe('peek');
  });
});


describe('peekTextFor', () => {
  // An item of this bundle carries no `peek` copy: its text is read from the bundle itself.
  const inBundle: SpecBundle = {
    ...bundle({
      targets: {
        'node:n1': { kind: 'node', label: { vi: 'n1' }, broken: false, exported: true, screenId: 'sA' },
        'node:r6': { kind: 'node', label: { vi: 'r6' }, broken: false, exported: true, screenId: 'sA', isRule: true },
        'node:empty': { kind: 'node', label: { vi: 'e' }, broken: false, exported: true, screenId: 'sA' },
        'node:b5': { ...refs.targets['node:b5'], peek: { vi: 'văn bản B5' } },
        'node:b6': { ...refs.targets['node:b5'] },
        'node:gone': refs.targets['node:gone'],
        'shared:cs': refs.targets['shared:cs'],
      },
      incoming: {},
    }),
    specs: { n1: { required: false, logic: { vi: 'văn bản n1' } }, empty: { required: false, logic: { vi: '  ' } } },
    logic: [{ id: 'r6', badge: 9, ruleNumber: 6, name: { vi: 'Làm tròn' }, logic: { vi: 'văn bản r6' } }],
  };
  const of = (key: string) => {
    const [kind, id] = key.split(':') as ['node' | 'shared', string];
    return peekTextFor(inBundle, refTargetOf(inBundle, kind, id), id);
  };

  it('reads an item of this bundle from specs, and a rule from bundle.logic', () => {
    expect(of('node:n1')).toEqual({ vi: 'văn bản n1' });
    expect(of('node:r6')).toEqual({ vi: 'văn bản r6' });
  });
  it('uses the carried peek for an item on another screen, and nothing when there is none', () => {
    expect(of('node:b5')).toEqual({ vi: 'văn bản B5' });
    expect(of('node:b6')).toBeUndefined();
  });
  it('gives no text for a blank item, a broken ref or a missing target; a shared spec uses its logic', () => {
    expect(of('node:empty')).toBeUndefined();
    expect(of('node:gone')).toBeUndefined();
    expect(peekTextFor(inBundle, undefined, 'x')).toBeUndefined();
    expect(of('shared:cs')).toEqual({ vi: 'giờ JST' });
  });
  it('makes an in-bundle item peekable without a carried copy', () => {
    const t = refTargetOf(inBundle, 'node', 'r6');
    expect(refAction(t, 'r6', 'sA', peekTextFor(inBundle, t, 'r6'))).toEqual({ type: 'peek', follow: { type: 'select', nodeId: 'r6' } });
    const plain = refTargetOf(inBundle, 'node', 'b6');
    expect(refAction(plain, 'b6', 'sA', peekTextFor(inBundle, plain, 'b6'))).toEqual({ type: 'href', href: './Ad_B.html?item=b5' });
  });
});
