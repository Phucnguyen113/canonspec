// The shared-spec management screen loads every row and filters client-side, so this logic is
// exercised directly -- same reasoning as screen-list-filter.test.ts: the page sits behind
// GitHub OAuth with no component harness, and every mistake here is silent. A filter that ORs
// where it should AND just shows more rows than asked for, and nothing about the screen looks
// wrong while the answer is quietly incorrect.
import { describe, expect, it } from 'vitest';
import {
  EMPTY_SHARED_SPEC_FILTER,
  filterSharedSpecs,
  isSharedSpecFilterActive,
  type SharedSpecFilterRow,
} from '@/lib/shared-spec-list-filter';

function row(overrides: Partial<SharedSpecFilterRow> = {}): SharedSpecFilterRow {
  return { code: 'CS-01', name: 'Timezone rule', itemCount: 3, ...overrides };
}

const rows = [
  row({ code: 'CS-01', name: 'Timezone rule', itemCount: 3 }),
  row({ code: 'CS-02', name: 'Định dạng ngày', itemCount: 0 }),
  row({ code: 'CS-03', name: 'Close popup button', itemCount: 0 }),
];

describe('filterSharedSpecs', () => {
  it('matches a substring of the code, ignoring case', () => {
    expect(filterSharedSpecs(rows, { q: 'cs-02', unusedOnly: false }).map((r) => r.code)).toEqual(['CS-02']);
  });

  it('matches a substring of the name, ignoring case', () => {
    expect(filterSharedSpecs(rows, { q: 'POPUP', unusedOnly: false }).map((r) => r.code)).toEqual(['CS-03']);
  });

  // The reason folding is shared with the screen list rather than reimplemented: shared-spec
  // names are Vietnamese prose, and nobody types the diacritics when searching.
  it('matches Vietnamese text typed without diacritics', () => {
    expect(filterSharedSpecs(rows, { q: 'dinh dang', unusedOnly: false }).map((r) => r.code)).toEqual(['CS-02']);
  });

  it('returns every row for an empty query', () => {
    expect(filterSharedSpecs(rows, EMPTY_SHARED_SPEC_FILTER)).toHaveLength(3);
  });

  it('returns every row for a whitespace-only query', () => {
    expect(filterSharedSpecs(rows, { q: '   ', unusedOnly: false })).toHaveLength(3);
  });

  // Guards the specific wrong turn where a no-match falls back to the unfiltered list, which
  // reads as "search did nothing" rather than "nothing matched".
  it('returns nothing when the query matches nothing', () => {
    expect(filterSharedSpecs(rows, { q: 'zzzz', unusedOnly: false })).toEqual([]);
  });

  it('keeps only rows with no consumers when unusedOnly is set', () => {
    expect(filterSharedSpecs(rows, { q: '', unusedOnly: true }).map((r) => r.code)).toEqual(['CS-02', 'CS-03']);
  });

  // AND between the two, not OR. Backwards, this would return CS-02 and CS-03 (every unused
  // row) for a query that names only one of them.
  it('intersects the query and the unused filter rather than uniting them', () => {
    expect(filterSharedSpecs(rows, { q: 'popup', unusedOnly: true }).map((r) => r.code)).toEqual(['CS-03']);
  });

  it('returns nothing when the query and the unused filter disagree', () => {
    expect(filterSharedSpecs(rows, { q: 'timezone', unusedOnly: true })).toEqual([]);
  });

  it('does not match a query straddling code and name', () => {
    expect(filterSharedSpecs(rows, { q: 'CS-01 Timezone', unusedOnly: false })).toEqual([]);
  });

  it('preserves the incoming order', () => {
    expect(filterSharedSpecs(rows, { q: 'cs-0', unusedOnly: false }).map((r) => r.code)).toEqual(['CS-01', 'CS-02', 'CS-03']);
  });
});

describe('isSharedSpecFilterActive', () => {
  it('is false for the empty filter', () => {
    expect(isSharedSpecFilterActive(EMPTY_SHARED_SPEC_FILTER)).toBe(false);
  });

  it('is false for a whitespace-only query', () => {
    expect(isSharedSpecFilterActive({ q: '  ', unusedOnly: false })).toBe(false);
  });

  it('is true for a real query', () => {
    expect(isSharedSpecFilterActive({ q: 'cs', unusedOnly: false })).toBe(true);
  });

  it('is true when only the unused filter is on', () => {
    expect(isSharedSpecFilterActive({ q: '', unusedOnly: true })).toBe(true);
  });

  it('is true when both are on', () => {
    expect(isSharedSpecFilterActive({ q: 'cs', unusedOnly: true })).toBe(true);
  });
});
