import { describe, expect, it } from 'vitest';
import type { SpecBundle } from '@screen-spec/shared';
import { initialShowCodes, persistShowCodes } from '../show-codes';

const b = (d?: boolean) => ({ ...(d === undefined ? {} : { showCodesDefault: d }) }) as SpecBundle;

describe('initialShowCodes', () => {
  it('uses bundle default', () => {
    expect(initialShowCodes(b(true), { getItem: () => null })).toBe(true);
    expect(initialShowCodes(b(), { getItem: () => null })).toBe(false);
    expect(initialShowCodes(b(true), null)).toBe(true);
  });
  it('stored value overrides', () => {
    expect(initialShowCodes(b(true), { getItem: () => '0' })).toBe(false);
    expect(initialShowCodes(b(false), { getItem: () => '1' })).toBe(true);
  });
  it('swallows getItem errors', () => {
    expect(initialShowCodes(b(true), { getItem: () => { throw new Error('x'); } })).toBe(true);
  });
});

describe('persistShowCodes', () => {
  it('writes 1/0 and never throws', () => {
    const calls: string[][] = [];
    persistShowCodes(true, { setItem: (k, v) => void calls.push([k, v]) });
    expect(calls).toEqual([['sv.showCodes', '1']]);
    expect(() => persistShowCodes(false, { setItem: () => { throw new Error('x'); } })).not.toThrow();
    expect(() => persistShowCodes(false, null)).not.toThrow();
  });
});
