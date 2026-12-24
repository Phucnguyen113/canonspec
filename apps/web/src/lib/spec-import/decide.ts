// What a sync does to one imported row (design 2026-12-22-spec-rewrite §5.3), and the source
// links the row ends with. Pure: the caller loads the hashes and links and writes the outcome.
import type { LinkMode, LinkRow } from '@/lib/source/links';

/**
 * - `write`: take the file (new row, or a verbatim row the file changed).
 * - `unchanged`: the row already holds the file's content.
 * - `edited`: changed in Canonspec since the last import: left as is, its links become rewritten.
 * - `rewritten`: owned by the reading layer (`hasRewrittenLinks`: a `rewritten` or `added` link):
 *   never touched by an import.
 * - `covered`: every piece of the row is covered by another element's rewritten (or dropped)
 *   link: the row goes (or is not created).
 */
export type RowVerdict = 'write' | 'unchanged' | 'edited' | 'rewritten' | 'covered';

export function decideRow(input: {
  exists: boolean;
  rowHash: string | null;
  wantHash: string;
  importHash: string | null;
  hasRewrittenLinks: boolean;
  allPiecesCoveredByOthers: boolean;
}): RowVerdict {
  const { exists, rowHash, wantHash, importHash, hasRewrittenLinks, allPiecesCoveredByOthers } = input;
  if (!exists) return allPiecesCoveredByOthers ? 'covered' : 'write';
  if (hasRewrittenLinks) return 'rewritten';
  if (rowHash !== wantHash && rowHash !== importHash) return 'edited';
  if (allPiecesCoveredByOthers) return 'covered';
  if (rowHash === wantHash) return 'unchanged';
  return 'write';
}

/** True when the element names pieces and every one is covered; never true for no pieces. */
export function allCovered(pieceIds: string[], covered: ReadonlySet<string>): boolean {
  return pieceIds.length > 0 && pieceIds.every((id) => covered.has(id));
}

/** The links an import manages (`setLinks`); `dropped` and `added` links belong to the reading layer and are never touched. */
export const isImportLink = (l: { mode: string }) => l.mode === 'verbatim' || l.mode === 'rewritten';

export type WantLink = { pieceId: string; mode: 'verbatim' | 'rewritten'; hashAtWrite: string | null };

/**
 * The piece links a row ends with after its verdict; null = leave its links as they are.
 * - `write` / `unchanged`: verbatim at the current piece hashes.
 * - `edited`: rewritten. Each link keeps the hash of the piece's previous verbatim link (what the
 *   person saw when editing). A row with no links at all is 1a data: the current hash when the
 *   file did not change since the last import (`legacyFileUnchanged`), else null (stale). A
 *   previous verbatim link whose piece is gone from the file (`removedPieceIds`; the row no longer
 *   names it) is kept as rewritten at its old hash, so the row shows "stale (source removed)".
 * - `alwaysVerbatim` (piece ids): pieces whose content the import writes whatever the verdict (a
 *   question's `Qn#state`): always verbatim at the current hash; with them, `rewritten` and
 *   `covered` keep the other links as they are and refresh these.
 */
export function linksForVerdict(
  verdict: RowVerdict,
  pieces: { id: string; hash: string }[],
  previous: LinkRow[],
  legacyFileUnchanged: boolean,
  alwaysVerbatim: ReadonlySet<string> = new Set(),
  removedPieceIds: ReadonlySet<string> = new Set(),
): WantLink[] | null {
  const verbatim = (p: { id: string; hash: string }): WantLink => ({ pieceId: p.id, mode: 'verbatim', hashAtWrite: p.hash });
  if (verdict === 'write' || verdict === 'unchanged') return pieces.map(verbatim);
  if (verdict !== 'edited') {
    const fixed = pieces.filter((p) => alwaysVerbatim.has(p.id));
    if (!fixed.length) return null;
    const kept = previous.flatMap((l): WantLink[] =>
      l.pieceId !== null && !alwaysVerbatim.has(l.pieceId) && (l.mode === 'verbatim' || l.mode === 'rewritten')
        ? [{ pieceId: l.pieceId, mode: l.mode, hashAtWrite: l.hashAtWrite }]
        : [],
    );
    return [...kept, ...fixed.map(verbatim)];
  }
  const hasLinks = previous.some((l) => l.pieceId !== null && isImportLink(l));
  const current = pieces.map((p): WantLink => {
    if (alwaysVerbatim.has(p.id)) return verbatim(p);
    const prev = previous.find((l) => l.pieceId === p.id && l.mode === 'verbatim');
    const hashAtWrite = hasLinks ? (prev?.hashAtWrite ?? null) : legacyFileUnchanged ? p.hash : null;
    return { pieceId: p.id, mode: 'rewritten', hashAtWrite };
  });
  const named = new Set(pieces.map((p) => p.id));
  const removed = previous.flatMap((l): WantLink[] =>
    l.pieceId !== null && l.mode === 'verbatim' && !named.has(l.pieceId) && removedPieceIds.has(l.pieceId)
      ? [{ pieceId: l.pieceId, mode: 'rewritten', hashAtWrite: l.hashAtWrite }]
      : [],
  );
  return [...current, ...removed];
}

/** Piece ids of the element's verbatim links that `pieces` no longer names (candidates for `removedPieceIds`). */
export function unnamedVerbatimPieces(previous: LinkRow[], pieces: { id: string }[]): string[] {
  const named = new Set(pieces.map((p) => p.id));
  return previous.flatMap((l) => (l.pieceId !== null && l.mode === 'verbatim' && !named.has(l.pieceId) ? [l.pieceId] : []));
}

/** Whether the element's `verbatim` and `rewritten` links already are exactly `want` (no write needed). */
export function sameLinks(previous: LinkRow[], want: WantLink[]): boolean {
  const have = previous.filter((l) => l.pieceId !== null && isImportLink(l));
  if (have.length !== want.length) return false;
  const byPiece = new Map(have.map((l) => [l.pieceId, l]));
  return want.every((w) => {
    const l = byPiece.get(w.pieceId);
    return !!l && l.mode === (w.mode satisfies LinkMode) && l.hashAtWrite === w.hashAtWrite;
  });
}
