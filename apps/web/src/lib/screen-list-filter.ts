import { normalizeSearchText, type ScreenCompletenessCounts, type TranslationCoverage } from '@canonspec/shared';

/** The four "unfinished work" dimensions, one per chip. They map 1:1 onto the chips already
 * rendered on each screen row, so a filter chip and a row chip can never disagree about what
 * counts as missing.
 *
 * `notWritten` covers both halves of it: no spec row at all, and a spec whose primary language
 * is blank. They are separate counts because they are separate states, but a single question to
 * filter by -- an author chasing unwritten items does not care which of the two they hit.
 *
 * There is deliberately no translation dimension. A filter answers "what do I do next", which
 * is the authoring axis; how far translation has got is a number to read and sort by, not a set
 * to narrow to. A chip for it also matched nothing at all on a single-language project, which is
 * a control that can only ever disappoint. */
export type MissingKind = 'notWritten' | 'section' | 'anchor';

/** Flat, serializable projection of a screen row -- deliberately not the Prisma `Screen`. The
 * page loads every node to compute completeness server-side; handing that array on to a Client
 * Component would serialize thousands of rows nobody reads. */
export type ScreenListRow = {
  id: string;
  screenId: string;
  name: string;
  status: string;
  designCount: number;
  nodeCount: number;
  /** First design's image URL (basePath applied), or null before any design is imported. */
  thumbnail: string | null;
  stats: ScreenCompletenessCounts;
  // The other axis, computed by the same page from the same nodes. Kept as its own field rather
  // than folded into `stats` so that neither this filter nor the row UI can average the two back
  // into one number -- which is what made the figure they replaced unactionable.
  coverage: TranslationCoverage;
  /** Questions to the client still open on this screen (Q&A). */
  openQuestions: number;
  /** Answered by the client, not yet acted on (the spec may still have to change). */
  answeredQuestions: number;
  /** Acceptance criteria whose latest imported QA result is NG. */
  failingTests: number;
};

export type ScreenFilterState = {
  q: string;
  statuses: string[];
  missing: MissingKind[];
};

export const EMPTY_FILTER: ScreenFilterState = { q: '', statuses: [], missing: [] };

/** Statuses in the order the review workflow moves through them, so the chips read as a
 * progression rather than as an alphabetised list. Anything outside this vocabulary still gets
 * a chip (see availableStatuses) -- it just sorts after the known ones. */
const STATUS_ORDER = ['draft', 'review', 'approved'];

/** Re-exported under its original name so existing callers and tests here are unaffected. The
 * implementation moved to packages/shared once a second list needed the same folding -- see
 * `normalizeSearchText` there for why the two must not diverge. */
export const normalize = normalizeSearchText;

export function isFilterActive(state: ScreenFilterState): boolean {
  return state.q.trim() !== '' || state.statuses.length > 0 || state.missing.length > 0;
}

/** Only the statuses actually present in this project -- same "quiet when clean" posture as the
 * completeness chips, which render nothing for a dimension with no findings. A chip that can
 * only ever return zero rows is noise.
 *
 * `alsoInclude` exists for one case: a status the user has already selected must keep its chip
 * even after the last screen holding it moves on, or the filter stays applied with nothing on
 * screen explaining why the list is empty. */
export function availableStatuses(rows: ScreenListRow[], alsoInclude: string[] = []): string[] {
  const present = [...new Set([...rows.map((row) => row.status), ...alsoInclude])];
  return present.sort((a, b) => {
    const ai = STATUS_ORDER.indexOf(a);
    const bi = STATUS_ORDER.indexOf(b);
    if (ai !== -1 && bi !== -1) return ai - bi;
    if (ai !== -1) return -1;
    if (bi !== -1) return 1;
    return a.localeCompare(b);
  });
}

function hasMissing(row: ScreenListRow, kind: MissingKind): boolean {
  switch (kind) {
    case 'notWritten':
      return row.stats.notWritten > 0;
    case 'section':
      return row.stats.unassignedSection > 0;
    case 'anchor':
      return row.stats.notAnchorConfirmed > 0;
  }
}

/** OR within each group, AND between groups: picking `draft` + `review` widens the result, but
 * adding a missing-work chip on top of them narrows it. That is what "show me the draft screens
 * that still need anchoring" means, and it is the combination most likely to be implemented
 * backwards, which is why it has its own test. */
export function filterScreens(rows: ScreenListRow[], state: ScreenFilterState): ScreenListRow[] {
  const q = normalize(state.q.trim());
  return rows.filter((row) => {
    // Each field on its own, deliberately not one joined haystack: joining them lets a query
    // straddle the boundary, so "001 admin" would match screenId Ad_CL_001 followed by name
    // "Admin - ...". That is a match no one typed on purpose.
    if (q !== '' && !normalize(row.screenId).includes(q) && !normalize(row.name).includes(q)) return false;
    if (state.statuses.length > 0 && !state.statuses.includes(row.status)) return false;
    if (state.missing.length > 0 && !state.missing.some((kind) => hasMissing(row, kind))) return false;
    return true;
  });
}

/** How the list is ordered. `authoring` is the completeness percentage; a language code sorts by
 * that language's translation coverage. Screen id is the stable tiebreak, so equal percentages
 * never reshuffle between renders. */
export type ScreenSort = { by: 'screenId' | 'authoring' | { language: string }; direction: 'asc' | 'desc' };

export const DEFAULT_SORT: ScreenSort = { by: 'screenId', direction: 'asc' };

function sortValue(row: ScreenListRow, by: ScreenSort['by']): number {
  if (by === 'authoring') return row.stats.percentComplete;
  if (typeof by === 'object') return row.coverage.languages.find((l) => l.language === by.language)?.percent ?? 0;
  return 0;
}

export function sortScreens(rows: ScreenListRow[], sort: ScreenSort): ScreenListRow[] {
  const sorted = [...rows];
  sorted.sort((a, b) => {
    const byId = a.screenId.localeCompare(b.screenId);
    if (sort.by === 'screenId') return sort.direction === 'asc' ? byId : -byId;
    const diff = sortValue(a, sort.by) - sortValue(b, sort.by);
    return diff !== 0 ? (sort.direction === 'asc' ? diff : -diff) : byId;
  });
  return sorted;
}
