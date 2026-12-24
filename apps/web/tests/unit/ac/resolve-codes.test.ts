import { describe, expect, it } from 'vitest';
import { resolveAcCodes } from '@/lib/ac/resolve-codes';

const acs = [
  { number: 5, externalKey: 'AC-9' },
  { number: 6, externalKey: null },
  { number: 31, externalKey: 'AC-31' },
];

describe('resolveAcCodes', () => {
  it('matches an original ID, in any case', () => {
    expect(resolveAcCodes(acs, ['AC-9']).found).toEqual([acs[0]]);
    expect(resolveAcCodes(acs, ['ac-31']).found).toEqual([acs[2]]);
  });
  it('never resolves a keyed criterion by its generated number', () => {
    const r = resolveAcCodes(acs, ['AC-5']);
    expect(r.found).toEqual([]);
    expect(r.unknown).toEqual(['AC-5']);
  });
  it('resolves unkeyed criteria by number and lists unknown codes', () => {
    const r = resolveAcCodes(acs, ['AC-6', '6', 'AC-77', 'nope']);
    expect(r.found).toEqual([acs[1]]);
    expect(r.unknown).toEqual(['AC-77', 'nope']);
  });
});
