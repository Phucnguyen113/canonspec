import { describe, expect, it } from 'vitest';
import type { SpecBundle, SpecBundleRefTarget } from '@screen-spec/shared';
import { fitCount, stripToggleState, rulesInView, stripOverflow } from '../rule-strip';

const tgt = (isRule: boolean): SpecBundleRefTarget => ({ kind: 'node', label: {}, broken: false, exported: true, ...(isRule ? { isRule: true } : {}) });

function bundle(outgoing?: Record<string, string[]>): SpecBundle {
  return {
    screen: { id: 's', name: 'S', meta: {} },
    designs: [],
    sections: [],
    nodes: [],
    specs: {},
    logic: [
      { id: 'R2', badge: 0, name: { vi: 'b' }, logic: { vi: '' }, ruleNumber: 2 },
      { id: 'R6', badge: 0, name: { vi: 'a' }, logic: { vi: '' }, ruleNumber: 6 },
    ],
    refs: {
      targets: { 'node:R2': tgt(true), 'node:R6': tgt(true), 'node:R9': tgt(true), 'node:n5': tgt(false) },
      incoming: {},
      ...(outgoing ? { outgoing } : {}),
    },
    languages: [{ code: 'vi', label: 'vi' }],
    lang: 'vi',
    chrome: 'vi',
    mode: 'table',
  } as unknown as SpecBundle;
}

describe('rulesInView', () => {
  it('dedupes, drops non-rules, sorts by rule number', () => {
    const b = bundle({ 'node:a': ['node:R6', 'node:R2'], 'node:b': ['node:R2', 'node:n5'] });
    expect(rulesInView(['a', 'b'], b)).toEqual(['node:R2', 'node:R6']);
  });
  it('is empty when no row mentions a rule or outgoing is missing', () => {
    expect(rulesInView(['a'], bundle({ 'node:a': ['node:n5'] }))).toEqual([]);
    expect(rulesInView(['a'], bundle())).toEqual([]);
  });
  it('drops rules that are not exported in bundle.logic', () => {
    expect(rulesInView(['a'], bundle({ 'node:a': ['node:R9', 'node:R2'] }))).toEqual(['node:R2']);
  });
});

describe('stripOverflow', () => {
  it('cuts to maxVisible', () => {
    expect(stripOverflow(['a', 'b', 'c', 'd', 'e'], 3)).toEqual({ shown: ['a', 'b', 'c'], hidden: 2 });
  });
  it('shows all when it fits', () => {
    expect(stripOverflow(['a', 'b'], 5)).toEqual({ shown: ['a', 'b'], hidden: 0 });
  });
});

describe('fitCount', () => {
  it('shows all when chips and the +n probe fit in two lines', () => {
    expect(fitCount([0, 0, 20], 20)).toBe(3);
    expect(fitCount([0, 0], 0)).toBe(2);
  });
  it('drops one chip when the probe would wrap to a third line', () => {
    expect(fitCount([0, 0, 20, 20], 40)).toBe(3);
  });
  it('cuts to the chips on two lines minus one for +n when they overflow', () => {
    expect(fitCount([0, 0, 20, 20, 40, 40], 40)).toBe(3);
  });
  it('keeps at least one chip and handles none', () => {
    expect(fitCount([0, 20, 40], 40)).toBe(1);
    expect(fitCount([], undefined)).toBe(0);
  });
});

describe('stripToggleState', () => {
  it('decides which toggle shows', () => {
    expect(stripToggleState({ expanded: false, hidden: 2, measured: true })).toBe('more');
    expect(stripToggleState({ expanded: true, hidden: 0, measured: false })).toBe('less');
    expect(stripToggleState({ expanded: false, hidden: 0, measured: true })).toBeNull();
    expect(stripToggleState({ expanded: false, hidden: 0, measured: false })).toBeNull();
  });
});
