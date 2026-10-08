// Excel auto-match v2 (Phase 2): match parsed spec items against a screen's Figma candidate
// pool. Root cause of v1's ~0 match rate (see plan brainstorm) was scoring itemName.en
// substring against figmaName/textContent alone -- figmaName is usually a generic
// design-system component name and textContent is mostly Japanese, so that single signal
// almost never fired. v2 gates on type first, then takes the best of three bilingual text
// signals, then resolves ties/contention with a global 1-1 greedy assignment.
//
// Pure and network-free like extract.ts/rank-candidates.ts -- P3's measurement script and
// P4's import layer both call this without a DB.
import type { ItemType } from './specbundle.schema';
import type { RankableCandidate } from './rank-candidates';

export interface MatchableItem {
  // Position within the parsed sheet (0-based) -- the order-consistency signal below
  // compares this against candidate.badge, not used as an identity key.
  index: number;
  // Named by the role each plays in matching, not by language: `designText` is the name in the
  // language the design's own text is written in, `layerName` the one its Figma layer names use.
  // import-plan.ts fills them from the languages declared for that import.
  itemName: { designText: string; layerName: string };
  itemType: ItemType;
}

export interface MatchCandidate extends Omit<RankableCandidate, 'itemType'> {
  itemType: ItemType;
  // Reading-order position from extract.ts -- the order-consistency signal's other half.
  badge: number;
  // Pass-through for Phase 4's node creation (Node.zOrder is required) -- not read by any
  // scoring/matching logic in this file.
  zOrder?: number;
}

export interface MatchOptions {
  // Minimum score gap between an item's top-1 and top-2 candidate to call top-1
  // unambiguous. Below this, both are left unassigned rather than guessing. Default is a
  // placeholder -- P3 tunes this against the real workbook + candidate pool (see
  // plans/2026-08-12-excel-import-v2/phase-03-match-rate-measurement-on-real-data.md).
  ambiguityMargin?: number;
  // Weight for designText<->textContent match (0/1/2 from textScoreOf). The primary signal:
  // the item name written in whatever language the design's own text uses, matched against that
  // text. Named for the role, not the language -- which language fills it is declared per import.
  designTextWeight?: number;
  // Weight for layerName<->figmaName token overlap (0..2 from tokenOverlapScore*2). Catches
  // cases like "Edit button" <-> "Button/ Edit" where figmaName is structured but not prose.
  layerNameWeight?: number;
  // Weight for layerName<->textContent match (0/1/2). Weakest of the three -- only fires when
  // the design's text happens to be in the same language as its layer names.
  layerNameInTextWeight?: number;
}

// Left at Phase 2's placeholder values -- Phase 3's real-data dry run
// (plans/2026-08-12-excel-import-v2/reports/match-rate-2026-08-12.md) had 0 TEXT-ish items
// in its only available sheet, so there was no false-positive/false-negative evidence to
// tune against. Its 2 non-text matches (both exact, via ja<->textContent) did confirm the
// v1 root cause is fixed. Revisit these once a richer real sample exists.
const DEFAULT_AMBIGUITY_MARGIN = 1;
const DEFAULT_DESIGN_TEXT_WEIGHT = 3;
const DEFAULT_LAYER_NAME_WEIGHT = 2.5;
const DEFAULT_LAYER_NAME_IN_TEXT_WEIGHT = 1.5;

// Kept in sync with rank-candidates.ts's MIN_SUBSTRING_MATCH_LEN (not exported from there --
// this operates on two arbitrary strings, not a RankableCandidate, so it can't reuse that
// function directly). Same rationale: below this length, a substring match is noise (a 1-2
// char item name or candidate name would coincidentally substring-match almost anything).
const MIN_SUBSTRING_MATCH_LEN = 3;

// 0 = no relation, 1 = substring either direction, 2 = exact (case-insensitive).
function textScoreOf(a: string, b: string): 0 | 1 | 2 {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!x || !y) return 0;
  if (x === y) return 2;
  if ((x.length >= MIN_SUBSTRING_MATCH_LEN && y.includes(x)) || (y.length >= MIN_SUBSTRING_MATCH_LEN && x.includes(y))) {
    return 1;
  }
  return 0;
}

function normalizeTokens(s: string): string[] {
  return s
    .trim()
    .toLowerCase()
    .split(/[\s/_-]+/)
    .filter(Boolean);
}

// Jaccard overlap in [0,1] -- catches "Edit button" <-> "Button/ Edit" where word order and
// separators differ but the token sets match.
function tokenOverlapScore(a: string, b: string): number {
  const tokensA = new Set(normalizeTokens(a));
  const tokensB = new Set(normalizeTokens(b));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let overlap = 0;
  for (const t of tokensA) if (tokensB.has(t)) overlap++;
  const union = new Set([...tokensA, ...tokensB]).size;
  return union === 0 ? 0 : overlap / union;
}

// Other is a wildcard on both sides: extract.ts assigns 'Other' to most frames/instances it
// can't classify, and an unclassified sheet item shouldn't be blocked from matching them.
function typeCompatible(itemType: ItemType, candidateType: ItemType): boolean {
  return itemType === 'Other' || candidateType === 'Other' || itemType === candidateType;
}

function textScore(
  item: MatchableItem,
  candidate: MatchCandidate,
  weights: Required<Pick<MatchOptions, 'designTextWeight' | 'layerNameWeight' | 'layerNameInTextWeight'>>,
): number {
  const textContent = candidate.textContent ?? '';
  const designTextScore = textScoreOf(item.itemName.designText, textContent) * weights.designTextWeight;
  const layerNameScore = tokenOverlapScore(item.itemName.layerName, candidate.figmaName) * 2 * weights.layerNameWeight;
  const layerNameInTextScore = textScoreOf(item.itemName.layerName, textContent) * weights.layerNameInTextWeight;
  return Math.max(designTextScore, layerNameScore, layerNameInTextScore);
}

// Linear-position deviation in [0,1]: how far candidate.badge sits from where item.index
// would predict it, both normalized to their own pool's span. Zero when the two pools are
// perfectly interleaved in the same order; grows toward 1 the more a pairing crosses the
// expected reading order. Used only as a sort tiebreak (see matchItems) -- never subtracted
// into a pair's text score, so it can never turn a real ambiguity (two candidates tying on
// text alone) into a false "resolved by order" pick, and never override a real text-score
// difference.
function orderDeviation(item: MatchableItem, candidate: MatchCandidate, numItems: number, numCandidates: number): number {
  const itemFraction = numItems > 1 ? item.index / (numItems - 1) : 0;
  const candidateFraction = numCandidates > 1 ? (candidate.badge - 1) / (numCandidates - 1) : 0;
  return Math.abs(itemFraction - candidateFraction);
}

interface ScoredPair {
  itemIndex: number;
  candidate: MatchCandidate;
  score: number;
  orderDeviation: number;
}

export interface MatchAssignment {
  itemIndex: number;
  candidate: MatchCandidate;
  score: number;
}

export interface MatchItemsResult {
  assignments: MatchAssignment[];
  // Items with real text signal but too close a call between top-1 and top-2 to trust --
  // distinct from an item with zero valid candidates (silently absent from assignments,
  // not flagged here: "no signal" is not "ambiguous").
  ambiguousItemIndexes: number[];
}

/**
 * Pipeline: type gate (hard filter) -> bilingual text score (best of ja/textContent,
 * en/figmaName token-overlap, en/textContent) -> order-consistency penalty (tiebreak, not a
 * gate) -> global greedy 1-1 assignment. Never returns a pair with zero text score -- a
 * tier/size/order-only "best of the pool" pick is not a real match.
 */
export function matchItems(items: MatchableItem[], candidates: MatchCandidate[], opts?: MatchOptions): MatchItemsResult {
  const margin = opts?.ambiguityMargin ?? DEFAULT_AMBIGUITY_MARGIN;
  const weights = {
    designTextWeight: opts?.designTextWeight ?? DEFAULT_DESIGN_TEXT_WEIGHT,
    layerNameWeight: opts?.layerNameWeight ?? DEFAULT_LAYER_NAME_WEIGHT,
    layerNameInTextWeight: opts?.layerNameInTextWeight ?? DEFAULT_LAYER_NAME_IN_TEXT_WEIGHT,
  };
  const numItems = items.length;
  const numCandidates = candidates.length;

  // Score desc, order-deviation asc -- order only decides which candidate is "first" among
  // pairs that already tie exactly on text score (see orderDeviation's comment); it never
  // changes which score value ends up as an item's top-1/top-2 for the ambiguity check below.
  const byScoreThenOrder = (a: ScoredPair, b: ScoredPair) => b.score - a.score || a.orderDeviation - b.orderDeviation;

  const pairsByItem = new Map<number, ScoredPair[]>();
  for (const item of items) {
    const pairs: ScoredPair[] = [];
    for (const candidate of candidates) {
      if (!typeCompatible(item.itemType, candidate.itemType)) continue;
      const score = textScore(item, candidate, weights);
      if (score <= 0) continue;
      pairs.push({ itemIndex: item.index, candidate, score, orderDeviation: orderDeviation(item, candidate, numItems, numCandidates) });
    }
    pairs.sort(byScoreThenOrder);
    pairsByItem.set(item.index, pairs);
  }

  const ambiguousItemIndexes: number[] = [];
  const eligibleItemIndexes: number[] = [];
  for (const item of items) {
    const pairs = pairsByItem.get(item.index)!;
    if (pairs.length === 0) continue;
    if (pairs.length >= 2 && pairs[0].score - pairs[1].score < margin) {
      ambiguousItemIndexes.push(item.index);
      continue;
    }
    eligibleItemIndexes.push(item.index);
  }

  const allPairs: ScoredPair[] = [];
  for (const idx of eligibleItemIndexes) allPairs.push(...pairsByItem.get(idx)!);
  allPairs.sort(byScoreThenOrder);

  const takenItems = new Set<number>();
  const takenCandidates = new Set<string>();
  const assignments: MatchAssignment[] = [];
  for (const pair of allPairs) {
    if (takenItems.has(pair.itemIndex) || takenCandidates.has(pair.candidate.figmaNodeId)) continue;
    takenItems.add(pair.itemIndex);
    takenCandidates.add(pair.candidate.figmaNodeId);
    assignments.push({ itemIndex: pair.itemIndex, candidate: pair.candidate, score: pair.score });
  }
  assignments.sort((a, b) => a.itemIndex - b.itemIndex);

  return { assignments, ambiguousItemIndexes };
}
