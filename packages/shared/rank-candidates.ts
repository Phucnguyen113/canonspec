// Ranks Figma candidates for the click-to-create picker (Phase 2) and, later, Excel
// auto-match (Phase 3, ranking by queryText with no point). Pure and network-free like
// extract.ts -- the caller does the hit-test (filter candidates whose bbox contains the
// click point) BEFORE calling this; this function only orders what it's given.
import { area, FRAME_STOPWORDS } from './extract';
import type { BBoxPercent } from './specbundle.schema';

export interface RankableCandidate {
  figmaNodeId: string;
  figmaName: string;
  itemType: string;
  textContent?: string | null;
  bbox: BBoxPercent;
  figmaComponentId?: string | null;
  collapsed?: boolean;
}

export interface RankOptions {
  queryText?: string;
}

// Lower is better -- component with a semantic (non-generic) name is the strongest
// signal; a generic/stopword name on a component still beats a plain layout frame;
// TEXT is last (it only surfaces on top when nothing tighter-fitting exists, via the
// size signal below outweighing this tier gap for oversized frame/component ancestors).
function tierOf(c: RankableCandidate): 0 | 1 | 2 | 3 {
  const isComponent = c.figmaComponentId != null;
  const isText = c.itemType === 'Text';
  if (isComponent) return FRAME_STOPWORDS.test(c.figmaName) ? 1 : 0;
  return isText ? 3 : 2;
}

// 0 = no match, 1 = substring either direction, 2 = exact (case-insensitive). Exported for
// match-candidates.ts (Phase 3), which needs to tell "top-1 has zero textual relation to the
// query" apart from "top-1 just won on tier/size" -- rankCandidates' ordering alone can't
// distinguish those two cases.
// Below this length, a substring match is noise, not signal -- e.g. a candidate literally
// named "No" or "C" (real short layer names in the wild) would otherwise satisfy
// `query.includes(name)` for almost any query, and a 1-2 char query would satisfy
// `name.includes(query)` against almost any candidate. Matters most for Phase 3's Excel
// auto-match, whose queries are whole item names run against the WHOLE candidate pool
// (no click-point pre-filter), so coincidental short substrings show up far more often
// than in Phase 2's already-narrowed, hit-tested candidate lists.
const MIN_SUBSTRING_MATCH_LEN = 3;

export function textMatchScore(c: RankableCandidate, query: string): 0 | 1 | 2 {
  const name = c.figmaName.toLowerCase();
  const content = (c.textContent ?? '').toLowerCase();
  if (name === query || content === query) return 2;
  if (
    (query.length >= MIN_SUBSTRING_MATCH_LEN && name.includes(query)) ||
    (query.length >= MIN_SUBSTRING_MATCH_LEN && content && content.includes(query)) ||
    (name.length >= MIN_SUBSTRING_MATCH_LEN && query.includes(name)) ||
    (content.length >= MIN_SUBSTRING_MATCH_LEN && query.includes(content))
  ) {
    return 1;
  }
  return 0;
}

function distanceToCenter(bbox: BBoxPercent, point: { x: number; y: number }): number {
  const cx = bbox.x + bbox.w / 2;
  const cy = bbox.y + bbox.h / 2;
  return Math.hypot(cx - point.x, cy - point.y);
}

const TIER_WEIGHT = 2;
const SIZE_WEIGHT = 1;
const TEXT_MATCH_WEIGHT = 3;

export interface ScoredCandidate<T extends RankableCandidate = RankableCandidate> {
  candidate: T;
  score: number; // lower is better, same scale rankCandidates sorts by
}

/**
 * Same ordering as `rankCandidates`, but keeps each candidate's raw score alongside it.
 * `rankCandidates` is a thin wrapper over this; match-candidates.ts (Phase 3) uses this
 * directly to measure the score gap between top-1 and top-2 for its ambiguity check, which
 * `rankCandidates`' plain ordered list can't express.
 */
export function scoreAndRankCandidates<T extends RankableCandidate>(
  candidates: T[],
  point: { x: number; y: number } | undefined,
  opts?: RankOptions,
): ScoredCandidate<T>[] {
  if (candidates.length === 0) return [];

  const query = opts?.queryText?.trim().toLowerCase() || undefined;
  const areas = candidates.map((c) => area(c.bbox));
  // Every non-zero-area candidate is scored relative to the tightest one in this set --
  // a component/frame many times larger than the tightest candidate (e.g. a whole-screen
  // wrapper) gets penalized enough that a smaller, weaker-tier candidate (e.g. a lone
  // TEXT with no tightly-fitting ancestor) can still win. Log scale so a 2x-3x size
  // difference (common between a component and its own text label) doesn't swamp the
  // tier signal, while 10x+ differences (an incidental ancestor) reliably do.
  const positiveAreas = areas.filter((a) => a > 0);
  const minArea = positiveAreas.length > 0 ? Math.min(...positiveAreas) : 1;

  const scored = candidates.map((c, i) => {
    const sizeRatio = areas[i] > 0 ? areas[i] / minArea : 1;
    const textScore = query ? textMatchScore(c, query) : 0;
    const score = tierOf(c) * TIER_WEIGHT + Math.log(sizeRatio) * SIZE_WEIGHT - textScore * TEXT_MATCH_WEIGHT;
    const distance = point ? distanceToCenter(c.bbox, point) : 0;
    return { candidate: c, score, distance };
  });

  scored.sort(
    (a, b) =>
      a.score - b.score ||
      // Collapsed repeat-group members (table rows 2..N) only ever tie with something
      // else in the no-point/queryText mode (their bbox never overlaps their own
      // representative's) -- when they do, the representative wins the tie.
      Number(!!a.candidate.collapsed) - Number(!!b.candidate.collapsed) ||
      a.distance - b.distance,
  );

  return scored.map(({ candidate, score }) => ({ candidate, score }));
}

/**
 * Order candidates best-match-first. `point` is the click location (already used by the
 * caller to filter to containing candidates) -- kept here only to break exact-score ties
 * by distance to bbox center; pass `undefined` for the no-geometry, queryText-only mode
 * Phase 3's Excel auto-match uses. `opts.queryText` boosts candidates whose figmaName or
 * textContent match it, for that same mode (and as a tiebreak signal here too).
 */
export function rankCandidates(
  candidates: RankableCandidate[],
  point: { x: number; y: number } | undefined,
  opts?: RankOptions,
): RankableCandidate[] {
  return scoreAndRankCandidates(candidates, point, opts).map((s) => s.candidate);
}
