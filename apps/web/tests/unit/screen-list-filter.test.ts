// The project screens page is behind GitHub OAuth and has no component harness, so this filter
// is exercised directly instead -- the same reasoning as board-bulk-selection.test.ts. It is
// also the part most worth pinning down: every mistake here is silent. A filter that ANDs where
// it should OR just shows fewer screens, and "fewer screens" is exactly what the user asked
// for, so nothing about the UI looks wrong while work quietly disappears from the list.
import { describe, expect, it } from 'vitest';
import type { LanguageCoverage, ScreenCompletenessCounts, TranslationCoverage } from '@canonspec/shared';
import {
  DEFAULT_SORT,
  EMPTY_FILTER,
  availableStatuses,
  filterScreens,
  isFilterActive,
  normalize,
  sortScreens,
  type ScreenListRow,
} from '@/lib/screen-list-filter';

// `notWritten` is derived, not defaulted: screenCompleteness always reports it as the sum of
// its two halves, so a fixture free to disagree would let a test pass against a shape the real
// producer can never emit.
function stats(overrides: Partial<ScreenCompletenessCounts> = {}): ScreenCompletenessCounts {
  const base = {
    totalItems: 10,
    completeItems: 10,
    percentComplete: 100,
    missingSpec: 0,
    missingPrimaryText: 0,
    unassignedSection: 0,
    notAnchorConfirmed: 0,
    ...overrides,
  };
  return { ...base, notWritten: overrides.notWritten ?? base.missingSpec + base.missingPrimaryText };
}

// Fully translated by default, so a test that cares about the translation axis says so.
function coverage(languages: LanguageCoverage[] = []): TranslationCoverage {
  return { notWritten: 0, translatable: 10, languages };
}

function row(overrides: Partial<ScreenListRow> = {}): ScreenListRow {
  return {
    id: 'n1',
    screenId: 'Ad_CL_001',
    name: 'Admin - Candidate list',
    status: 'draft',
    designCount: 1,
    nodeCount: 10,
    thumbnail: null,
    stats: stats(),
    coverage: coverage(),
    openQuestions: 0,
    answeredQuestions: 0,
    failingTests: 0,
    ...overrides,
  };
}

describe('normalize', () => {
  it('strips Vietnamese diacritics and lowercases', () => {
    expect(normalize('Màn hình')).toBe('man hinh');
    expect(normalize('ĐỔI MẬT KHẨU')).toBe('doi mat khau');
  });

  // `đ` is a distinct letter, not `d` plus a combining mark, so NFD alone never handles it.
  it('folds đ, which NFD leaves untouched', () => {
    expect(normalize('đăng')).toBe('dang');
  });

  it('covers every Vietnamese vowel modifier', () => {
    expect(normalize('ăâêôơư')).toBe('aaeoou');
  });
});

describe('isFilterActive', () => {
  it('is false for the empty filter', () => {
    expect(isFilterActive(EMPTY_FILTER)).toBe(false);
  });

  // Otherwise a stray space in the search box would show the "showing X of Y" line with
  // nothing actually filtered.
  it('is false for a whitespace-only query', () => {
    expect(isFilterActive({ ...EMPTY_FILTER, q: '   ' })).toBe(false);
  });

  it('is true once any dimension is set', () => {
    expect(isFilterActive({ ...EMPTY_FILTER, q: 'ad' })).toBe(true);
    expect(isFilterActive({ ...EMPTY_FILTER, statuses: ['draft'] })).toBe(true);
    expect(isFilterActive({ ...EMPTY_FILTER, missing: ['notWritten'] })).toBe(true);
  });
});

describe('filterScreens', () => {
  it('returns every row, in order, for the empty filter', () => {
    const rows = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })];
    expect(filterScreens(rows, EMPTY_FILTER).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('matches on screenId', () => {
    const rows = [row({ id: 'a', screenId: 'Ad_CL_001' }), row({ id: 'b', screenId: 'Ad_JF_002' })];
    expect(filterScreens(rows, { ...EMPTY_FILTER, q: 'ad_cl' }).map((r) => r.id)).toEqual(['a']);
  });

  it('matches on name', () => {
    const rows = [row({ id: 'a', name: 'Admin - Candidate list' }), row({ id: 'b', name: 'Create Jobfair' })];
    expect(filterScreens(rows, { ...EMPTY_FILTER, q: 'jobfair' }).map((r) => r.id)).toEqual(['b']);
  });

  it('matches an accented name typed without accents', () => {
    const rows = [row({ id: 'a', name: 'Đổi mật khẩu' }), row({ id: 'b', name: 'Create Jobfair' })];
    expect(filterScreens(rows, { ...EMPTY_FILTER, q: 'doi mat' }).map((r) => r.id)).toEqual(['a']);
  });

  it('returns nothing when the query matches nothing', () => {
    expect(filterScreens([row()], { ...EMPTY_FILTER, q: 'zzz' })).toEqual([]);
  });

  // screenId and name are searched separately, so a query cannot straddle the two fields.
  it('does not match across the screenId/name boundary', () => {
    const rows = [row({ id: 'a', screenId: 'Ad_CL_001', name: 'Admin - Candidate list' })];
    expect(filterScreens(rows, { ...EMPTY_FILTER, q: '001 admin' })).toEqual([]);
    expect(filterScreens(rows, { ...EMPTY_FILTER, q: '001' }).map((r) => r.id)).toEqual(['a']);
  });

  it('ORs the selected statuses', () => {
    const rows = [row({ id: 'a', status: 'draft' }), row({ id: 'b', status: 'review' }), row({ id: 'c', status: 'approved' })];
    expect(filterScreens(rows, { ...EMPTY_FILTER, statuses: ['draft', 'review'] }).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('ORs the selected missing dimensions', () => {
    const rows = [
      row({ id: 'a', stats: stats({ missingSpec: 3 }) }),
      row({ id: 'b', stats: stats({ notAnchorConfirmed: 2 }) }),
      row({ id: 'c', stats: stats({ unassignedSection: 1 }) }),
    ];
    expect(filterScreens(rows, { ...EMPTY_FILTER, missing: ['notWritten', 'anchor'] }).map((r) => r.id)).toEqual(['a', 'b']);
  });

  // The combination most likely to be built backwards: two groups must narrow each other, not
  // widen. A draft screen with nothing missing has to drop out.
  it('ANDs the status group against the missing group', () => {
    const rows = [
      row({ id: 'a', status: 'draft', stats: stats({ missingSpec: 1 }) }),
      row({ id: 'b', status: 'draft', stats: stats() }),
      row({ id: 'c', status: 'review', stats: stats({ missingSpec: 1 }) }),
    ];
    expect(filterScreens(rows, { ...EMPTY_FILTER, statuses: ['draft'], missing: ['notWritten'] }).map((r) => r.id)).toEqual(['a']);
  });

  it('ANDs the query against the status group', () => {
    const rows = [
      row({ id: 'a', name: 'Admin - Candidate list', status: 'draft' }),
      row({ id: 'b', name: 'Admin - Admin list', status: 'approved' }),
    ];
    expect(filterScreens(rows, { ...EMPTY_FILTER, q: 'admin', statuses: ['draft'] }).map((r) => r.id)).toEqual(['a']);
  });


  it('catches a row whose items have a spec but nothing in the primary language', () => {
    // The two halves of "not written" are separate counts but one thing to filter for.
    const rows = [row({ id: 'a', stats: stats({ missingPrimaryText: 3 }) }), row({ id: 'b', stats: stats() })];
    expect(filterScreens(rows, { ...EMPTY_FILTER, missing: ['notWritten'] }).map((r) => r.id)).toEqual(['a']);
  });
});

describe('availableStatuses', () => {
  it('omits statuses no screen in this project has', () => {
    const rows = [row({ status: 'draft' }), row({ status: 'draft' })];
    expect(availableStatuses(rows)).toEqual(['draft']);
  });

  it('orders by review workflow, not alphabetically', () => {
    const rows = [row({ status: 'approved' }), row({ status: 'draft' }), row({ status: 'review' })];
    expect(availableStatuses(rows)).toEqual(['draft', 'review', 'approved']);
  });

  // An unknown status is still real data -- hiding its chip would make those screens
  // unreachable by filter.
  it('keeps an unrecognised status, sorted after the known ones', () => {
    const rows = [row({ status: 'archived' }), row({ status: 'draft' })];
    expect(availableStatuses(rows)).toEqual(['draft', 'archived']);
  });

  it('returns an empty list for no rows', () => {
    expect(availableStatuses([])).toEqual([]);
  });

  // Without this, selecting `review` and then approving the last review screen would drop the
  // chip while the filter stayed applied -- an empty list with its cause hidden.
  it('keeps a selected status that no row has any more', () => {
    expect(availableStatuses([row({ status: 'approved' })], ['review'])).toEqual(['review', 'approved']);
  });

  it('does not duplicate a selected status that rows still have', () => {
    expect(availableStatuses([row({ status: 'draft' })], ['draft'])).toEqual(['draft']);
  });
});


describe('sortScreens', () => {
  function coveredRow(id: string, screenId: string, percent: number, authoring: number): ScreenListRow {
    return row({
      id,
      screenId,
      stats: stats({ percentComplete: authoring }),
      coverage: coverage([{ language: 'ja', translatable: 10, translated: percent / 10, percent }]),
    });
  }

  it('orders by a language\'s coverage when asked, not by the authoring figure', () => {
    const rows = [coveredRow('a', 'S1', 30, 90), coveredRow('b', 'S2', 90, 10)];
    expect(sortScreens(rows, { by: { language: 'ja' }, direction: 'desc' }).map((r) => r.id)).toEqual(['b', 'a']);
    expect(sortScreens(rows, { by: 'authoring', direction: 'desc' }).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('breaks ties on screen id, so equal percentages never reshuffle between renders', () => {
    const rows = [coveredRow('b', 'S2', 50, 50), coveredRow('a', 'S1', 50, 50)];
    expect(sortScreens(rows, { by: 'authoring', direction: 'desc' }).map((r) => r.screenId)).toEqual(['S1', 'S2']);
  });

  it('treats a language the row has no figure for as zero rather than dropping the row', () => {
    const rows = [coveredRow('a', 'S1', 80, 0), row({ id: 'b', screenId: 'S2' })];
    expect(sortScreens(rows, { by: { language: 'ja' }, direction: 'desc' }).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('defaults to screen id ascending', () => {
    const rows = [coveredRow('b', 'S2', 1, 1), coveredRow('a', 'S1', 9, 9)];
    expect(sortScreens(rows, DEFAULT_SORT).map((r) => r.screenId)).toEqual(['S1', 'S2']);
  });
});
