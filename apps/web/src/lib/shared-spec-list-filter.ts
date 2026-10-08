import { normalizeSearchText } from '@screen-spec/shared';

/** Only what filtering actually reads. Narrower than SharedSpecUsageDTO on purpose: the filter
 * has no business knowing about locales, timestamps or approval counts, and a test fixture for
 * it should not have to invent them. */
export type SharedSpecFilterRow = {
  code: string;
  name: string;
  itemCount: number;
};

export type SharedSpecFilterState = {
  q: string;
  /** Narrow to shared specs no spec item consumes yet. Not a warning: authoring one ahead of any
   *  screen is the point of the management screen, so this only ever hides rows -- it never
   *  flags the ones it keeps. */
  unusedOnly: boolean;
};

export const EMPTY_SHARED_SPEC_FILTER: SharedSpecFilterState = { q: '', unusedOnly: false };

export function isSharedSpecFilterActive(state: SharedSpecFilterState): boolean {
  return state.q.trim() !== '' || state.unusedOnly;
}

/** AND between the query and the unused filter: "the unused ones matching this text", not
 * "unused, plus anything matching". Generic in the row type so callers get their own richer row
 * back rather than the narrowed shape.
 *
 * Order is the caller's -- the list arrives sorted by code from the core and filtering must not
 * reshuffle it. */
export function filterSharedSpecs<T extends SharedSpecFilterRow>(rows: T[], state: SharedSpecFilterState): T[] {
  const q = normalizeSearchText(state.q.trim());
  return rows.filter((row) => {
    // Each field on its own, deliberately not one joined haystack: joining lets a query straddle
    // the boundary, so "CS-01 Timezone" would match the code followed by the name -- a match
    // nobody typed on purpose. Same reasoning as screen-list-filter.
    if (q !== '' && !normalizeSearchText(row.code).includes(q) && !normalizeSearchText(row.name).includes(q)) return false;
    if (state.unusedOnly && row.itemCount !== 0) return false;
    return true;
  });
}
